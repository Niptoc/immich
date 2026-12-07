import { BadRequestException, Injectable } from '@nestjs/common';
import AsyncLock from 'async-lock';
import sharp from 'sharp';
import z from 'zod';
import type { AutoOrientOptions, AutoOrientResult } from '@immich/plugin-sdk';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetEditAction } from 'src/dtos/editing.dto.js';
import { AssetType, JobName, Permission } from 'src/enum.js';
import { OrientationPredictionSchema } from 'src/repositories/machine-learning.repository.js';
import { AssetService } from 'src/services/asset.service.js';
import { BaseService } from 'src/services/base.service.js';
import { isPanorama } from 'src/utils/asset.util.js';

const inferenceLock = new AsyncLock();

export const AutoOrientOptionsSchema = z
  .object({
    minConfidence: z.number().min(0.5).max(1).default(0.9),
    minMargin: z.number().min(0).max(1).default(0.5),
    dryRun: z.boolean().default(false),
  })
  .strict();

@Injectable()
export class PhotoOrientationService extends BaseService {
  async autoOrient(auth: AuthDto, assetId: string, options: AutoOrientOptions = {}): Promise<AutoOrientResult> {
    const parsed = AutoOrientOptionsSchema.safeParse(options);
    if (!parsed.success || !z.uuid().safeParse(assetId).success) {
      throw new BadRequestException('Invalid automatic orientation parameters');
    }
    const config = parsed.data;
    await this.requireAccess({ auth, permission: Permission.AssetEditCreate, ids: [assetId] });
    const asset = await this.assetRepository.getById(assetId, { exifInfo: true });
    // Workflow plugins execute with the photo owner's identity, including on shared photos.
    if (!asset || asset.ownerId !== auth.user.id) {
      throw new BadRequestException('Photo unavailable');
    }
    if (
      asset.type !== AssetType.Image ||
      asset.deletedAt ||
      asset.isOffline ||
      asset.livePhotoVideoId ||
      !asset.exifInfo?.exifImageWidth ||
      !asset.exifInfo.exifImageHeight ||
      /\.(gif|svg)$/i.test(asset.originalPath) ||
      isPanorama({ originalFileName: asset.originalFileName, projectionType: asset.exifInfo.projectionType })
    ) {
      return { status: 'unsupported' };
    }
    const edits = await this.assetEditRepository.getAll(assetId);
    if (asset.isEdited || edits.length > 0) {
      return { status: 'already-edited' };
    }
    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!machineLearning.enabled) {
      throw new BadRequestException('Machine learning must be enabled to detect photo orientation');
    }
    // Inference uses the EXIF-corrected original. No original or thumbnail is rewritten.
    const prediction = await inferenceLock.acquire('photo-orientation', async () => {
      const input = await sharp(asset.originalPath, { limitInputPixels: 100_000_000, failOn: 'error' })
        .autoOrient()
        .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .png()
        .toBuffer();
      return OrientationPredictionSchema.parse(await this.machineLearningRepository.detectOrientation(input));
    });
    const result = (status: AutoOrientResult['status']): AutoOrientResult => ({ status, ...prediction });
    if (prediction.confidence < config.minConfidence || prediction.margin < config.minMargin) {
      this.logger.log(
        `Photo orientation ${assetId}: uncertain (angle=${prediction.angle}, confidence=${prediction.confidence})`,
      );
      return result('uncertain');
    }
    if (prediction.angle === 0) {
      return result('already-upright');
    }
    if (config.dryRun) {
      this.logger.log(
        `Photo orientation ${assetId}: simulation (angle=${prediction.angle}, confidence=${prediction.confidence})`,
      );
      return result('simulated');
    }
    const edit = { action: AssetEditAction.Rotate, parameters: { angle: prediction.angle } } as const;
    await BaseService.create(AssetService, this).validateEdits(auth, assetId, { edits: [edit] });
    // Recheck under the same row lock as manual editing: inference can take seconds.
    if (!(await this.assetEditRepository.createIfUnedited(assetId, auth.user.id, edit))) {
      return result('changed');
    }
    await this.jobRepository.queue({ name: JobName.AssetEditThumbnailGeneration, data: { id: assetId } });
    this.logger.log(
      `Photo orientation ${assetId}: rotated ${prediction.angle} degrees (confidence=${prediction.confidence})`,
    );
    return result('rotated');
  }
}
