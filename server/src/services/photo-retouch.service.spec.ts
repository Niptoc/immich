import sharp from 'sharp';
import { defaults } from 'src/dtos/config.dto.js';
import { PhotoRetouchService, chooseRetouchScene, retouchSceneLight } from 'src/services/photo-retouch.service.js';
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

describe(PhotoRetouchService.name, () => {
  const auth = AuthFactory.create();
  const asset = getForAsset(AssetFactory.from({ ownerId: auth.user.id }).build());
  let preview: string;
  let sut: PhotoRetouchService;
  let mocks: ReturnType<typeof newTestService>['mocks'];

  beforeAll(async () => {
    preview = (
      await sharp({ create: { width: 20, height: 12, channels: 3, background: '#222222' } })
        .png()
        .toBuffer()
    ).toString('base64');
  });

  beforeEach(() => {
    ({ sut, mocks } = newTestService(PhotoRetouchService));
    vi.spyOn(sut, 'getConfig').mockResolvedValue(defaults);
    mocks.asset.getById.mockResolvedValue(asset);
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    for (const axis of axes) mocks.machineLearning.encodeText.mockResolvedValueOnce(JSON.stringify(axis));
    mocks.machineLearning.encodeImage.mockResolvedValue('[1,0,0,0]');
  });

  it('uses the visual and textual CLIP encoders and returns a bounded night correction without writing edits', async () => {
    expect(await sut.suggest(auth, asset.id, preview)).toMatchObject({ status: 'ready', light: { brightness: 7 } });
    expect(mocks.machineLearning.encodeImage).toHaveBeenCalledWith(
      expect.any(Buffer),
      defaults.machineLearning.clip,
      expect.any(Number),
    );
    expect(mocks.machineLearning.encodeText).toHaveBeenCalledTimes(4);
    expect(await sut.suggest(auth, asset.id, preview)).toMatchObject({ status: 'ready' });
    expect(mocks.machineLearning.encodeText).toHaveBeenCalledTimes(4);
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

  it('returns a fallback status for an unavailable or ambiguous model', async () => {
    mocks.machineLearning.encodeImage.mockRejectedValueOnce(new Error('Unavailable'));
    expect(await sut.suggest(auth, asset.id, preview)).toEqual({ status: 'unavailable' });
    mocks.machineLearning.encodeImage.mockResolvedValue('[0.707,0.707,0,0]');
    expect(await sut.suggest(auth, asset.id, preview)).toEqual({ status: 'uncertain' });
  });

  it('holds back the correction for a dark scene', () => {
    const pixels = Uint8Array.from([20, 20, 20, 255, 40, 40, 40, 255]);
    expect(chooseRetouchScene(axes[0], axes)).toBe('night');
    expect(retouchSceneLight(pixels, 'night').brightness).toBeLessThan(
      retouchSceneLight(pixels, 'daylight').brightness,
    );
  });
});
