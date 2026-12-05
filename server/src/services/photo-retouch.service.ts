import {
  PHOTO_RETOUCH_PREVIEW_EDGE,
  suggestPhotoLight,
  type PhotoLightAdjustments,
  type PhotoRetouchResult,
} from '@immich/sdk';
import { BadRequestException, Injectable } from '@nestjs/common';
import sharp from 'sharp';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType, Permission } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { isSmartSearchEnabled } from 'src/utils/misc.js';

const scenes = [
  { name: 'night', prompt: 'A naturally dark photo of an outdoor scene at night' },
  { name: 'backlit', prompt: 'A backlit portrait, a dark person in front of a bright background' },
  { name: 'daylight', prompt: 'A photo of a scene in normal natural daylight' },
  { name: 'indoor', prompt: 'A normally lit photograph taken indoors' },
] as const;
type Scene = (typeof scenes)[number]['name'];

const inferenceTimeout = 12_000;

function unitVector(encoded: string): number[] {
  const vector: unknown = JSON.parse(encoded);
  if (!Array.isArray(vector) || vector.length === 0 || !vector.every(Number.isFinite)) {
    throw new Error('Invalid CLIP embedding');
  }
  const norm = Math.hypot(...vector);
  if (norm === 0 || !Number.isFinite(norm)) throw new Error('Invalid CLIP embedding norm');
  return vector.map((value: number) => value / norm);
}

export function chooseRetouchScene(image: number[], prompts: number[][]): Scene | undefined {
  const scores = scenes.map((scene, index) => {
    const prompt = prompts[index];
    if (prompt?.length !== image.length) throw new Error('Incompatible CLIP embeddings');
    return { scene: scene.name, score: image.reduce((total, value, i) => total + value * prompt[i], 0) };
  });
  scores.sort((left, right) => right.score - left.score);
  const [best, runnerUp] = scores;
  return best.score >= 0.16 && best.score - runnerUp.score >= 0.015 ? best.scene : undefined;
}

export function retouchSceneLight(pixels: Uint8Array, scene: Scene): PhotoLightAdjustments {
  const light = suggestPhotoLight(pixels);
  if (scene === 'night') {
    return {
      ...light,
      brightness: Math.min(7, light.brightness),
      contrast: Math.min(4, light.contrast),
      shadows: Math.min(8, light.shadows),
      whitePoint: Math.min(4, light.whitePoint),
    };
  }
  if (scene === 'backlit') {
    return { ...light, contrast: Math.min(2, light.contrast), shadows: Math.round(light.shadows * 1.25) };
  }
  return { ...light, brightness: Math.round(light.brightness * 0.8), contrast: Math.round(light.contrast * 0.8) };
}

@Injectable()
export class PhotoRetouchService extends BaseService {
  private prompts?: { modelName: string; vectors: Promise<number[][]> };
  private readonly pending = new Set<string>();

  private promptVectors(modelName: string) {
    if (this.prompts?.modelName === modelName) return this.prompts.vectors;
    const vectors = Promise.all(
      scenes.map(async ({ prompt }) =>
        unitVector(
          await this.machineLearningRepository.encodeText(prompt, { modelName, language: 'en' }, inferenceTimeout),
        ),
      ),
    ).catch((error: unknown) => {
      if (this.prompts?.vectors === vectors) this.prompts = undefined;
      throw error;
    });
    this.prompts = { modelName, vectors };
    return vectors;
  }

  async suggest(auth: AuthDto, id: string, preview: string): Promise<PhotoRetouchResult> {
    await this.requireAccess({ auth, permission: Permission.AssetEditCreate, ids: [id] });
    const asset = await this.assetRepository.getById(id);
    if (!asset || asset.type !== AssetType.Image || asset.deletedAt || asset.isOffline) {
      throw new BadRequestException('Photo unavailable');
    }

    const { machineLearning } = await this.getConfig({ withCache: true });
    const userId = auth.user.id;
    if (!isSmartSearchEnabled(machineLearning) || this.pending.has(userId) || this.pending.size >= 2) {
      return { status: 'unavailable' };
    }

    this.pending.add(userId);
    try {
      const input = sharp(Buffer.from(preview, 'base64'), { limitInputPixels: PHOTO_RETOUCH_PREVIEW_EDGE ** 2 });
      const pixels = await input
        .metadata()
        .then(({ format, width, height }) => {
          if (format !== 'png' || width > PHOTO_RETOUCH_PREVIEW_EDGE || height > PHOTO_RETOUCH_PREVIEW_EDGE) {
            throw new Error('Invalid preview dimensions or format');
          }
          return input.clone().toColourspace('srgb').ensureAlpha().raw().toBuffer();
        })
        .catch(() => {
          throw new BadRequestException('Invalid photo preview');
        });
      const image = await input.clone().flatten({ background: '#808080' }).jpeg().toBuffer();
      const { clip } = machineLearning;
      try {
        const [encoded, prompts] = await Promise.all([
          this.machineLearningRepository.encodeImage(image, clip, inferenceTimeout),
          this.promptVectors(clip.modelName),
        ]);
        const scene = chooseRetouchScene(unitVector(encoded), prompts);
        return scene ? { status: 'ready', light: retouchSceneLight(pixels, scene) } : { status: 'uncertain' };
      } catch {
        this.logger.warn('CLIP photo retouch analysis unavailable');
        return { status: 'unavailable' };
      }
    } finally {
      this.pending.delete(userId);
    }
  }
}
