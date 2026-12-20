import { suggestPhotoColor } from '@immich/sdk';
import sharp from 'sharp';
import { defaults } from 'src/dtos/config.dto.js';
import {
  PhotoRetouchService,
  RETOUCH_SCENES,
  chooseRetouchScene,
  encodeRetouchScenes,
  retouchSceneSettings,
} from 'src/services/photo-retouch.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { getForAsset } from 'test/mappers.js';
import { newTestService } from 'test/utils.js';

const axes = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
];
const promptAxis = (prompt: string) =>
  JSON.stringify(axes[RETOUCH_SCENES.findIndex((scene) => scene.prompts.includes(prompt))]);
const pixelsOf = (...rgb: number[][]) => Uint8Array.from(rgb.flatMap((pixel) => [...pixel, 255]));

describe(PhotoRetouchService.name, () => {
  const auth = AuthFactory.create();
  const asset = getForAsset(AssetFactory.from({ ownerId: auth.user.id }).build());
  let preview: string;
  let sut: PhotoRetouchService;
  let mocks: ReturnType<typeof newTestService>['mocks'];

  beforeAll(async () => {
    const png = await sharp({ create: { width: 20, height: 12, channels: 3, background: '#222222' } })
      .png()
      .toBuffer();
    preview = png.toString('base64');
  });

  beforeEach(() => {
    ({ sut, mocks } = newTestService(PhotoRetouchService));
    vi.spyOn(sut, 'getConfig').mockResolvedValue(defaults);
    mocks.asset.getById.mockResolvedValue(asset);
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.machineLearning.encodeText.mockImplementation((prompt: string) => Promise.resolve(promptAxis(prompt)));
    mocks.machineLearning.encodeImage.mockResolvedValue('[1,0,0,0]');
  });

  it('uses the visual and textual encoders and returns a bounded night correction without writing edits', async () => {
    expect(await sut.suggest(auth, asset.id, preview)).toMatchObject({
      status: 'ready',
      scene: 'night',
      settings: { brightness: 7, saturation: 0 },
    });
    expect(mocks.machineLearning.encodeImage).toHaveBeenCalledWith(
      expect.any(Buffer),
      defaults.machineLearning.clip,
      expect.any(Number),
    );
    const prompts = RETOUCH_SCENES.reduce((total, scene) => total + scene.prompts.length, 0);
    expect(mocks.machineLearning.encodeText).toHaveBeenCalledTimes(prompts);
    expect(await sut.suggest(auth, asset.id, preview)).toMatchObject({ status: 'ready' });
    expect(mocks.machineLearning.encodeText).toHaveBeenCalledTimes(prompts);
    expect(mocks.job.queue).not.toHaveBeenCalled();
  });

  it('requires access before sending the preview to the model', async () => {
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
    await expect(sut.suggest(auth, asset.id, preview)).rejects.toThrow();
    expect(mocks.machineLearning.encodeImage).not.toHaveBeenCalled();
  });

  it('rejects invalid previews before model inference', async () => {
    await expect(sut.suggest(auth, asset.id, 'AAAA')).rejects.toThrow('Invalid photo preview');
    expect(mocks.machineLearning.encodeImage).not.toHaveBeenCalled();
  });

  it('returns a fallback status for an unavailable or ambiguous model and logs the cause', async () => {
    mocks.machineLearning.encodeImage.mockRejectedValueOnce(new Error('Connection refused'));
    expect(await sut.suggest(auth, asset.id, preview)).toEqual({ status: 'unavailable' });
    expect(mocks.logger.warn).toHaveBeenCalledWith(expect.stringContaining('Connection refused'));
    mocks.machineLearning.encodeImage.mockResolvedValue('[0.707,0.707,0,0]');
    expect(await sut.suggest(auth, asset.id, preview)).toEqual({ status: 'uncertain' });
  });

  it('reports a busy analyser instead of an unavailable one', async () => {
    const { promise, resolve: release } = Promise.withResolvers<string>();
    mocks.machineLearning.encodeImage.mockReturnValueOnce(promise);
    const first = sut.suggest(auth, asset.id, preview);
    await vi.waitFor(() => expect(mocks.machineLearning.encodeImage).toHaveBeenCalled());
    expect(await sut.suggest(auth, asset.id, preview)).toEqual({ status: 'busy' });
    release('[1,0,0,0]');
    expect(await first).toMatchObject({ status: 'ready' });
  });

  it('decides on the gap between scenes, at the similarity scale of SigLIP models', () => {
    // SigLIP similarities stay far below CLIP's (≈0.05–0.1): only the relative gap may matter.
    const scenes = axes;
    const image = [0.09, 0.05, 0.06, 0.04];
    expect(chooseRetouchScene(image, scenes)).toBe('night');
    expect(chooseRetouchScene([0.06, 0.05, 0.055, 0.04], scenes)).toBeUndefined();
    // Backlit needs a wider gap than a daylight scene.
    expect(chooseRetouchScene([0.04, 0.075, 0.06, 0.05], scenes)).toBeUndefined();
    expect(chooseRetouchScene([0.04, 0.05, 0.065, 0.05], scenes)).toBe('daylight');
  });

  it('averages the prompt embeddings of each scene', async () => {
    const vectors = await encodeRetouchScenes((prompt) => Promise.resolve(promptAxis(prompt)));
    expect(vectors).toEqual(axes);
  });

  it('holds back the correction for a dark scene', () => {
    const pixels = pixelsOf([20, 20, 20], [40, 40, 40]);
    expect(retouchSceneSettings(pixels, 'night').brightness).toBeLessThan(
      retouchSceneSettings(pixels, 'daylight').brightness,
    );
  });

  it('never darkens a backlit subject and holds the bright background', () => {
    const pixels = pixelsOf(
      ...Array.from({ length: 30 }, () => [245, 245, 240]),
      ...Array.from({ length: 10 }, () => [30, 28, 26]),
    );
    const settings = retouchSceneSettings(pixels, 'backlit');
    expect(settings.brightness).toBeGreaterThanOrEqual(0);
    expect(settings.shadows).toBeGreaterThanOrEqual(15);
    expect(settings.highlights).toBeLessThanOrEqual(-10);
    expect(retouchSceneSettings(pixels, 'daylight').brightness).toBeLessThan(0);
  });

  it('cools an orange indoor cast more than a warm daylight scene', () => {
    const orange = pixelsOf(...Array.from({ length: 20 }, () => [170, 130, 90]));
    expect(suggestPhotoColor(orange).temperature).toBeLessThan(0);
    const indoor = retouchSceneSettings(orange, 'indoor').temperature;
    const daylight = retouchSceneSettings(orange, 'daylight').temperature;
    expect(indoor).toBeLessThan(daylight);
    expect(daylight).toBeLessThan(0);
    expect(indoor).toBeGreaterThanOrEqual(-20);
  });

  it('leaves a neutral image neutral', () => {
    const grey = pixelsOf([60, 60, 60], [128, 128, 128], [200, 200, 200]);
    expect(suggestPhotoColor(grey)).toMatchObject({ temperature: 0, tint: 0 });
  });
});
