import {
  PHOTO_RETOUCH_PREVIEW_EDGE,
  suggestPhotoColor,
  suggestPhotoLight,
  type PhotoRetouchResult,
  type PhotoRetouchScene,
  type PhotoRetouchSettings,
} from '@immich/sdk';
import { BadRequestException, Injectable } from '@nestjs/common';
import sharp from 'sharp';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType, Permission } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { isSmartSearchEnabled } from 'src/utils/misc.js';

// Each scene is described by several prompts whose text embeddings are averaged (prompt ensembling).
// The decision only compares scenes with each other: absolute similarities depend on the model
// (CLIP ≈ 0.2–0.3, SigLIP ≈ 0.05–0.1), the gap between the best scenes does not. A scene that leads to
// a strong correction (night, backlit) needs a wider gap. Calibrated on 56k photos with SigLIP2 SO400M:
// about 78 % of photos receive a scene, 1.6 % of them backlit.
export const RETOUCH_SCENES: ReadonlyArray<{ name: PhotoRetouchScene; margin: number; prompts: readonly string[] }> = [
  {
    name: 'night',
    margin: 0.015,
    prompts: [
      'a photo taken at night',
      'a dark photo of a city at night',
      'a night scene lit by street lights',
      'a photo of the night sky',
      'a dimly lit photo taken in the dark',
    ],
  },
  {
    name: 'backlit',
    margin: 0.02,
    prompts: [
      'a backlit photo with the sun behind the subject',
      'a dark silhouette against a bright sky',
      'a person in front of a bright window with the face in shadow',
      'a backlit portrait taken against the light',
      'a photo taken facing the sun',
    ],
  },
  {
    name: 'daylight',
    margin: 0.01,
    prompts: [
      'a photo taken outdoors in daylight',
      'an outdoor landscape on a sunny day',
      'a photo of a street in the daytime',
      'an outdoor photo on an overcast day',
      'a photo of people outside during the day',
    ],
  },
  {
    name: 'indoor',
    margin: 0.01,
    prompts: [
      'a photo taken indoors',
      'a photo of a room inside a house',
      'an indoor photo under artificial light',
      'a photo of people inside at home',
      'an indoor photo in a restaurant or a shop',
    ],
  },
];

const inferenceTimeout = 12_000;
const maxConcurrentAnalyses = 2;

export function unitVector(encoded: string | number[]): number[] {
  const vector: unknown = typeof encoded === 'string' ? JSON.parse(encoded) : encoded;
  if (!Array.isArray(vector) || vector.length === 0 || !vector.every(Number.isFinite)) {
    throw new Error('Invalid CLIP embedding');
  }
  const norm = Math.hypot(...vector);
  if (norm === 0 || !Number.isFinite(norm)) throw new Error('Invalid CLIP embedding norm');
  return vector.map((value: number) => value / norm);
}

/** Encode every prompt and return one normalised mean embedding per scene, in RETOUCH_SCENES order. */
export async function encodeRetouchScenes(encodeText: (prompt: string) => Promise<string>): Promise<number[][]> {
  return Promise.all(
    RETOUCH_SCENES.map(async ({ prompts }) => {
      const vectors = await Promise.all(prompts.map(async (prompt) => unitVector(await encodeText(prompt))));
      if (vectors.some((vector) => vector.length !== vectors[0].length))
        throw new Error('Incompatible CLIP embeddings');
      return unitVector(vectors[0].map((_, i) => vectors.reduce((total, vector) => total + vector[i], 0)));
    }),
  );
}

export function chooseRetouchScene(image: number[], sceneVectors: number[][]): PhotoRetouchScene | undefined {
  const scores = RETOUCH_SCENES.map((scene, index) => {
    const vector = sceneVectors[index];
    if (vector?.length !== image.length) throw new Error('Incompatible CLIP embeddings');
    return { scene, score: image.reduce((total, value, i) => total + value * vector[i], 0) };
  });
  scores.sort((left, right) => right.score - left.score);
  const [best, runnerUp] = scores;
  return best.score - runnerUp.score >= best.scene.margin ? best.scene.name : undefined;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

// White balance is only partly corrected, and less so towards the colour a scene is expected to have:
// a golden-hour landscape stays warm, a lamp-lit room loses most of its orange cast.
// [factor for a warming correction, factor for a cooling correction, tint factor]
const colorStrength: Record<PhotoRetouchScene, [number, number, number]> = {
  daylight: [0.6, 0.25, 0.4],
  indoor: [0.25, 0.6, 0.4],
  night: [0.2, 0.2, 0.2],
  backlit: [0.3, 0.15, 0.3],
};

export function retouchSceneSettings(pixels: Uint8Array, scene: PhotoRetouchScene): PhotoRetouchSettings {
  const light = suggestPhotoLight(pixels);
  const color = suggestPhotoColor(pixels);
  const [warming, cooling, tinting] = colorStrength[scene];
  const temperature = Math.round(clamp(color.temperature * (color.temperature > 0 ? warming : cooling), -20, 20)) || 0;
  const tint = Math.round(clamp(color.tint * tinting, -10, 10)) || 0;
  const saturation = scene === 'night' ? 0 : scene === 'backlit' ? Math.min(5, color.saturation) : color.saturation;
  const colors = { temperature, tint, saturation };

  if (scene === 'night') {
    return {
      ...light,
      ...colors,
      brightness: Math.min(7, light.brightness),
      contrast: Math.min(4, light.contrast),
      shadows: Math.min(8, light.shadows),
      whitePoint: Math.min(4, light.whitePoint),
    };
  }
  if (scene === 'backlit') {
    // A bright background raises the mean: never darken the (already dark) subject, lift it and hold the sky.
    return {
      ...light,
      ...colors,
      brightness: Math.max(0, light.brightness),
      contrast: Math.min(2, light.contrast),
      shadows: clamp(Math.max(Math.round(light.shadows * 1.5), 15), 0, 30),
      highlights: Math.min(-10, light.highlights),
      whitePoint: 0,
    };
  }
  return {
    ...light,
    ...colors,
    brightness: Math.round(light.brightness * 0.8),
    contrast: Math.round(light.contrast * 0.8),
  };
}

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

@Injectable()
export class PhotoRetouchService extends BaseService {
  private scenes?: { modelName: string; vectors: Promise<number[][]> };
  private readonly pending = new Set<string>();

  private sceneVectors(modelName: string) {
    if (this.scenes?.modelName === modelName) return this.scenes.vectors;
    const vectors = encodeRetouchScenes((prompt) =>
      this.machineLearningRepository.encodeText(prompt, { modelName, language: 'en' }, inferenceTimeout),
    ).catch((error: unknown) => {
      if (this.scenes?.vectors === vectors) this.scenes = undefined;
      throw error;
    });
    this.scenes = { modelName, vectors };
    return vectors;
  }

  async suggest(auth: AuthDto, id: string, preview: string): Promise<PhotoRetouchResult> {
    await this.requireAccess({ auth, permission: Permission.AssetEditCreate, ids: [id] });
    const asset = await this.assetRepository.getById(id);
    if (!asset || asset.type !== AssetType.Image || asset.deletedAt || asset.isOffline) {
      throw new BadRequestException('Photo unavailable');
    }

    const { machineLearning } = await this.getConfig({ withCache: true });
    if (!isSmartSearchEnabled(machineLearning)) {
      this.logger.debug('Photo retouch unavailable: smart search is disabled');
      return { status: 'unavailable' };
    }
    const userId = auth.user.id;
    if (this.pending.has(userId) || this.pending.size >= maxConcurrentAnalyses) {
      return { status: 'busy' };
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
        const [encoded, scenes] = await Promise.all([
          this.machineLearningRepository.encodeImage(image, clip, inferenceTimeout),
          this.sceneVectors(clip.modelName),
        ]);
        const scene = chooseRetouchScene(unitVector(encoded), scenes);
        if (!scene) return { status: 'uncertain' };
        return { status: 'ready', scene, settings: retouchSceneSettings(pixels, scene) };
      } catch (error) {
        this.logger.warn(`Photo retouch analysis unavailable (model ${clip.modelName}): ${errorMessage(error)}`);
        return { status: 'unavailable' };
      }
    } finally {
      this.pending.delete(userId);
    }
  }
}
