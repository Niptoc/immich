import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { defaults } from 'src/dtos/config.dto.js';
import { AssetEditAction } from 'src/dtos/editing.dto.js';
import { AssetType, JobName } from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { ORIENTATION_RECORD_KEY, PhotoOrientationService } from 'src/services/photo-orientation.service.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { getForAsset } from 'test/mappers.js';
import { newTestService } from 'test/utils.js';

describe(PhotoOrientationService.name, () => {
  let directory: string;
  let original: string;
  let sut: PhotoOrientationService;
  let mocks: ReturnType<typeof newTestService>['mocks'];
  const auth = AuthFactory.create();
  let asset: ReturnType<typeof getForAsset>;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'immich-orientation-'));
    original = join(directory, 'original.jpg');
    await sharp({ create: { width: 80, height: 40, channels: 3, background: 'red' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toFile(original);
  });
  afterAll(() => rm(directory, { recursive: true, force: true }));
  beforeEach(() => {
    ({ sut, mocks } = newTestService(PhotoOrientationService));
    asset = getForAsset(
      AssetFactory.from({ ownerId: auth.user.id, originalPath: original })
        .exif({ exifImageWidth: 80, exifImageHeight: 40, orientation: '6' })
        .build(),
    );
    mocks.asset.getById.mockResolvedValue(asset);
    mocks.asset.getForEdit.mockResolvedValue({
      type: AssetType.Image,
      livePhotoVideoId: null,
      originalPath: original,
      originalFileName: asset.originalFileName,
      orientation: '6',
      projectionType: null,
      exifImageWidth: 80,
      exifImageHeight: 40,
    });
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
    mocks.assetEdit.getAll.mockResolvedValue([]);
    mocks.assetEdit.createIfUnedited.mockResolvedValue(true);
    mocks.machineLearning.detectOrientation.mockResolvedValue({ angle: 90, confidence: 0.999, margin: 0.998 });
    mocks.job.queue.mockResolvedValue();
    mocks.asset.getMetadataByKey.mockResolvedValue(undefined);
    mocks.asset.upsertMetadata.mockResolvedValue([]);
    vi.spyOn(sut, 'getConfig').mockResolvedValue({
      ...defaults,
      machineLearning: { ...defaults.machineLearning, enabled: true },
    });
  });

  it.each([90, 180, 270] as const)(
    'stores a reversible %s degree edit and leaves original bytes unchanged',
    async (angle) => {
      mocks.machineLearning.detectOrientation.mockResolvedValue({ angle, confidence: 0.999, margin: 0.998 });
      const before = await readFile(original);
      expect(await sut.autoOrient(auth, asset.id)).toMatchObject({ status: 'rotated', angle });
      expect(mocks.assetEdit.createIfUnedited).toHaveBeenCalledWith(asset.id, auth.user.id, {
        action: AssetEditAction.Rotate,
        parameters: { angle },
      });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.AssetEditThumbnailGeneration,
        data: { id: asset.id },
      });
      expect(await readFile(original)).toEqual(before);
      const metadata = await sharp(mocks.machineLearning.detectOrientation.mock.calls[0][0]).metadata();
      expect(metadata).toMatchObject({ width: 40, height: 80 });
    },
  );

  const record = (value: Record<string, unknown>) => ({
    version: 1,
    model: 'EfficientNetV2-Orientation-v2',
    checksum: asset.checksum.toString('hex'),
    ...value,
  });
  const stored = () => mocks.asset.upsertMetadata.mock.calls.map(([, items]) => items[0].value);
  it('records the applied rotation for this file', async () => {
    await sut.autoOrient(auth, asset.id);
    expect(mocks.asset.upsertMetadata).toHaveBeenLastCalledWith(asset.id, [
      {
        key: ORIENTATION_RECORD_KEY,
        value: record({ outcome: 'rotated', prediction: { angle: 90, confidence: 0.999, margin: 0.998 } }),
      },
    ]);
  });
  it.each(['rotated', 'edited', 'unreadable'])(
    'never acts again on a file already handled (%s), even after its edits were removed',
    async (outcome) => {
      mocks.asset.getMetadataByKey.mockResolvedValue({
        key: ORIENTATION_RECORD_KEY,
        value: record({ outcome }),
        updatedAt: new Date(),
      });
      expect(await sut.autoOrient(auth, asset.id)).toMatchObject({ status: 'already-processed' });
      expect(mocks.assetEdit.getAll).not.toHaveBeenCalled();
      expect(mocks.machineLearning.detectOrientation).not.toHaveBeenCalled();
      expect(mocks.assetEdit.createIfUnedited).not.toHaveBeenCalled();
      expect(mocks.asset.upsertMetadata).not.toHaveBeenCalled();
    },
  );
  it('reuses a previous analysis of the same file with the current thresholds', async () => {
    mocks.asset.getMetadataByKey.mockResolvedValue({
      key: ORIENTATION_RECORD_KEY,
      value: record({ outcome: 'predicted', prediction: { angle: 180, confidence: 0.95, margin: 0.9 } }),
      updatedAt: new Date(),
    });
    expect(await sut.autoOrient(auth, asset.id, { minConfidence: 0.99 })).toMatchObject({ status: 'uncertain' });
    expect(await sut.autoOrient(auth, asset.id)).toMatchObject({ status: 'rotated', angle: 180 });
    expect(mocks.machineLearning.detectOrientation).not.toHaveBeenCalled();
    expect(stored().at(-1)).toMatchObject({ outcome: 'rotated' });
  });
  it.each([{ checksum: 'a replaced file' }, { model: 'another model' }, { version: 2 }])(
    'analyses again when the record does not match: %o',
    async (change) => {
      mocks.asset.getMetadataByKey.mockResolvedValue({
        key: ORIENTATION_RECORD_KEY,
        value: { ...record({ outcome: 'rotated' }), ...change },
        updatedAt: new Date(),
      });
      expect(await sut.autoOrient(auth, asset.id)).toMatchObject({ status: 'rotated' });
      expect(mocks.machineLearning.detectOrientation).toHaveBeenCalledTimes(1);
    },
  );
  it('records edited photos so removing their edits later does not rotate them', async () => {
    asset.isEdited = true;
    await sut.autoOrient(auth, asset.id);
    expect(stored()).toEqual([record({ outcome: 'edited' })]);
  });
  it('treats an unreadable original as unsupported and remembers it', async () => {
    asset.originalPath = join(directory, 'missing.cr3');
    expect(await sut.autoOrient(auth, asset.id)).toEqual({ status: 'unsupported' });
    expect(mocks.machineLearning.detectOrientation).not.toHaveBeenCalled();
    expect(stored()).toEqual([record({ outcome: 'unreadable' })]);
  });
  it('does not alter upright photos', async () => {
    mocks.machineLearning.detectOrientation.mockResolvedValue({ angle: 0, confidence: 0.999, margin: 0.998 });
    expect(await sut.autoOrient(auth, asset.id)).toMatchObject({ status: 'already-upright' });
    expect(mocks.assetEdit.createIfUnedited).not.toHaveBeenCalled();
    expect(stored()).toEqual([
      record({ outcome: 'predicted', prediction: { angle: 0, confidence: 0.999, margin: 0.998 } }),
    ]);
  });
  it.each([
    { confidence: 0.8, margin: 0.7 },
    { confidence: 0.99, margin: 0.01 },
  ])('abstains for ambiguous predictions: %o', async (scores) => {
    mocks.machineLearning.detectOrientation.mockResolvedValue({ angle: 180, ...scores });
    expect(await sut.autoOrient(auth, asset.id)).toMatchObject({ status: 'uncertain' });
    expect(mocks.assetEdit.createIfUnedited).not.toHaveBeenCalled();
  });
  it('simulates without writing or queueing thumbnails', async () => {
    expect(await sut.autoOrient(auth, asset.id, { dryRun: true })).toMatchObject({ status: 'simulated', angle: 90 });
    expect(mocks.assetEdit.createIfUnedited).not.toHaveBeenCalled();
    expect(mocks.asset.upsertMetadata).not.toHaveBeenCalled();
    expect(mocks.job.queue).not.toHaveBeenCalled();
  });
  it('skips previous manual or automatic edits before inference', async () => {
    asset.isEdited = true;
    expect(await sut.autoOrient(auth, asset.id)).toEqual({ status: 'already-edited' });
    expect(mocks.machineLearning.detectOrientation).not.toHaveBeenCalled();
  });
  it('rechecks concurrent changes after inference', async () => {
    mocks.assetEdit.createIfUnedited.mockResolvedValue(false);
    expect(await sut.autoOrient(auth, asset.id)).toMatchObject({ status: 'changed' });
    expect(mocks.job.queue).not.toHaveBeenCalled();
    expect(stored().at(-1)).toMatchObject({ outcome: 'edited' });
  });
  it.each([
    { type: AssetType.Video },
    { deletedAt: new Date() },
    { isOffline: true },
    { livePhotoVideoId: crypto.randomUUID() },
  ])('skips unsupported photos: %o', async (change) => {
    Object.assign(asset, change);
    expect(await sut.autoOrient(auth, asset.id)).toEqual({ status: 'unsupported' });
    expect(mocks.machineLearning.detectOrientation).not.toHaveBeenCalled();
  });
  it('does not read a photo owned by a different account', async () => {
    asset.ownerId = crypto.randomUUID();
    await expect(sut.autoOrient(auth, asset.id)).rejects.toThrow('Photo unavailable');
    expect(mocks.machineLearning.detectOrientation).not.toHaveBeenCalled();
  });
  it('requires edit permissions before accessing the image', async () => {
    mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
    await expect(sut.autoOrient(auth, asset.id)).rejects.toThrow();
    expect(mocks.asset.getById).not.toHaveBeenCalled();
  });
  it('fails without changing edits if machine learning is unavailable', async () => {
    mocks.machineLearning.detectOrientation.mockRejectedValue(new Error('ML unavailable'));
    await expect(sut.autoOrient(auth, asset.id)).rejects.toThrow('ML unavailable');
    expect(mocks.assetEdit.createIfUnedited).not.toHaveBeenCalled();
    // Nothing is remembered, so the photo is analysed again once machine learning is back.
    expect(mocks.asset.upsertMetadata).not.toHaveBeenCalled();
  });
  it.each([{ minConfidence: 1.1 }, { minConfidence: NaN }, { minMargin: -0.1 }, { dryRun: 'yes' }])(
    'rejects malformed workflow configuration: %o',
    async (config) => {
      await expect(sut.autoOrient(auth, asset.id, config as never)).rejects.toThrow(
        'Invalid automatic orientation parameters',
      );
      expect(mocks.asset.getById).not.toHaveBeenCalled();
    },
  );
  it('rejects malformed ML responses before writing', async () => {
    mocks.machineLearning.detectOrientation.mockResolvedValue({ angle: 45, confidence: 1, margin: 1 } as never);
    await expect(sut.autoOrient(auth, asset.id)).rejects.toThrow();
    expect(mocks.assetEdit.createIfUnedited).not.toHaveBeenCalled();
  });
  it('bounds concurrent image decoding and inference in a process', async () => {
    let active = 0;
    let maximum = 0;
    mocks.machineLearning.detectOrientation.mockImplementation(async () => {
      maximum = Math.max(maximum, ++active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active--;
      return { angle: 90, confidence: 0.999, margin: 0.998 };
    });
    await Promise.all([
      sut.autoOrient(auth, asset.id, { dryRun: true }),
      sut.autoOrient(auth, asset.id, { dryRun: true }),
    ]);
    expect(maximum).toBe(1);
  });
  it.each([90, 180, 270])('maps the model correction to a native clockwise %s degree edit', async (angle) => {
    const image = await sharp({ create: { width: 80, height: 40, channels: 3, background: 'blue' } })
      .composite([
        {
          input: await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } })
            .png()
            .toBuffer(),
          left: 0,
          top: 0,
        },
      ])
      .png()
      .toBuffer();
    const renderer = new MediaRepository(LoggingRepository.create());
    const expected = await sharp(image).rotate(angle).raw().toBuffer({ resolveWithObject: true });
    const actual = await renderer['edit'](sharp(image), [{ action: AssetEditAction.Rotate, parameters: { angle } }])
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(actual.info.width).toBe(expected.info.width);
    expect(actual.info.height).toBe(expected.info.height);
    // Check the four quadrant interiors, away from native affine interpolation seams.
    for (const x of [0.25, 0.75]) {
      for (const y of [0.25, 0.75]) {
        const area = {
          left: Math.floor(actual.info.width * x),
          top: Math.floor(actual.info.height * y),
          width: 1,
          height: 1,
        };
        expect(await sharp(actual.data, { raw: actual.info }).extract(area).raw().toBuffer()).toEqual(
          await sharp(expected.data, { raw: expected.info }).extract(area).raw().toBuffer(),
        );
      }
    }
  });
});
