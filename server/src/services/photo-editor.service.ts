import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { extname } from 'node:path';
import { StorageCore } from 'src/cores/storage.core.js';
import { AssetMediaStatus } from 'src/dtos/asset-media-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetEditsCopyDto, type AssetEditActionItem } from 'src/dtos/editing.dto.js';
import { AssetFileType, Permission, StorageFolder } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { TagRepository } from 'src/repositories/tag.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { AssetService } from 'src/services/asset.service.js';
import { isGranted, requireAccess } from 'src/utils/access.js';

export function editedFilename(filename: string): string {
  const extension = extname(filename);
  const supported = ['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff'];
  return `${filename.slice(0, filename.length - extension.length)}-edited${supported.includes(extension.toLowerCase()) ? extension : '.jpg'}`;
}

@Injectable()
export class PhotoEditorService {
  private logger = new Logger(PhotoEditorService.name);
  constructor(
    private assets: AssetRepository,
    private access: AccessRepository,
    private renderer: MediaRepository,
    private storage: StorageRepository,
    private users: UserRepository,
    private tags: TagRepository,
    private media: AssetMediaService,
    private editor: AssetService,
  ) {}

  async saveCopy(auth: AuthDto, id: string, dto: AssetEditsCopyDto) {
    if (
      auth.apiKey &&
      !isGranted({ requested: [Permission.AssetEditCreate, Permission.AssetUpload], current: auth.apiKey.permissions })
    ) {
      throw new ForbiddenException('Editing and upload permissions are required');
    }
    await requireAccess(this.access, { auth, permission: Permission.AssetUpload, ids: [auth.user.id] });
    await this.editor.validateEdits(auth, id, dto);
    const source = await this.assets.getById(id, { exifInfo: true, files: true, tags: true });
    if (!source || source.ownerId !== auth.user.id || source.deletedAt)
      throw new BadRequestException('Photo unavailable');
    const filename = editedFilename(source.originalFileName);
    const uuid = randomUUID();
    const output = StorageCore.getNestedPath(StorageFolder.Upload, auth.user.id, `${uuid}${extname(filename)}`);
    this.storage.mkdirSync(StorageCore.getNestedFolder(StorageFolder.Upload, auth.user.id, uuid));
    let result: Awaited<ReturnType<AssetMediaService['uploadAsset']>>;
    try {
      const dimensions = await this.renderer.renderEditedCopy(
        source.originalPath,
        dto.edits as AssetEditActionItem[],
        output,
      );
      const sidecar = source.files?.find((file) => file.type === AssetFileType.Sidecar)?.path;
      await this.renderer.copyPhotoMetadata(source.originalPath, output, sidecar);
      if (
        source.exifInfo &&
        !(await this.renderer.writeExif(
          {
            ...source.exifInfo,
            orientation: '1',
            exifImageWidth: dimensions.width,
            exifImageHeight: dimensions.height,
            profileDescription: 'sRGB',
            colorspace: 'sRGB',
            dateTimeOriginal: source.exifInfo.dateTimeOriginal ? new Date(source.exifInfo.dateTimeOriginal) : null,
            modifyDate: source.exifInfo.modifyDate ? new Date(source.exifInfo.modifyDate) : null,
          },
          output,
        ))
      )
        throw new BadRequestException('Unable to preserve photo metadata');
      // A unique XMP document identity makes even identical renders independent uploads.
      await this.renderer.identifyEditedCopy(output, uuid, source.exifInfo?.description ?? '');
      const bytes = await this.storage.readFile(output);
      const user = await this.users.get(auth.user.id, {});
      if (!user) throw new BadRequestException('User unavailable');
      const metadata = await this.assets.getMetadata(id);
      result = await this.media.uploadAsset(
        {
          ...auth,
          user: { ...auth.user, quotaSizeInBytes: user.quotaSizeInBytes, quotaUsageInBytes: user.quotaUsageInBytes },
        },
        {
          filename,
          fileCreatedAt: source.fileCreatedAt,
          fileModifiedAt: source.fileModifiedAt,
          visibility: source.visibility,
          isFavorite: source.isFavorite,
          metadata: metadata.map(({ key, value }) => ({ key, value })),
        },
        {
          uuid,
          originalPath: output,
          originalName: filename,
          size: bytes.length,
          checksum: createHash('sha1').update(bytes).digest(),
        },
      );
    } catch (error) {
      // Nothing was imported yet: the rendered file is the only trace to remove.
      await this.storage.unlink(output).catch(() => {});
      throw error;
    }
    if (result.status !== AssetMediaStatus.CREATED) {
      // A duplicate points at another existing asset: remove only our rendered file, never that asset.
      await this.storage.unlink(output).catch(() => {});
      throw new BadRequestException('Unable to create an independent photo');
    }
    // The copy is now a regular asset (quota, jobs). Copying tags is best effort: a failure keeps
    // the valid copy instead of hard-deleting it and leaving its quota and queued jobs behind.
    const tagged = (source.tags ?? []).map((tag) => ({ assetId: result.id, tagId: tag.id }));
    if (tagged.length > 0) {
      try {
        await this.tags.upsertAssetIds(tagged);
      } catch (error) {
        this.logger.warn(`Edited copy ${result.id} created without its tags: ${error}`);
      }
    }
    return result;
  }
}
