import { newCollagePhoto, newCollageTheme } from '@immich/sdk';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetEditAction } from 'src/dtos/editing.dto.js';
import { AssetType } from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { CollageService } from 'src/services/collage.service.js';
import { automock } from 'test/utils.js';

const RED = { r: 220, g: 20, b: 20 };
const BLUE = { r: 20, g: 20, b: 220 };

/** Left half red, right half blue: any crop or quarter turn is visible in the rendered pixels. */
async function halves(path: string) {
  const half = (background: typeof RED) =>
    sharp({ create: { width: 300, height: 450, channels: 3, background } })
      .png()
      .toBuffer();
  await sharp({ create: { width: 600, height: 450, channels: 3, background: '#000' } })
    .composite([
      { input: await half(RED), left: 0, top: 0 },
      { input: await half(BLUE), left: 300, top: 0 },
    ])
    .jpeg({ quality: 95 })
    .toFile(path);
}

const isBlue = ([r, , b]: number[]) => b > 150 && r < 100;
const isRed = ([r, , b]: number[]) => r > 150 && b < 100;

async function pixel(image: Buffer, x: number, y: number) {
  const { data, info } = await sharp(image).raw().toBuffer({ resolveWithObject: true });
  const offset = (y * info.width + x) * info.channels;
  return [...data.subarray(offset, offset + 3)];
}

describe('collages use the photo as edited in Immich', () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'collage-edits-'));
    vi.spyOn(StorageCore, 'getMediaLocation').mockReturnValue(folder);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(folder, { recursive: true, force: true });
  });

  function setup(edits: unknown[]) {
    const auth = { user: { id: randomUUID() } } as AuthDto;
    const sourceId = randomUUID();
    const originalPath = join(folder, 'source.jpg');
    const files = new Map<string, Buffer>();
    const renderer = new MediaRepository(
      automock(LoggingRepository, { args: [, { getEnv: () => ({}) }], strict: false }),
    );
    const asset = {
      id: sourceId,
      type: AssetType.Image,
      originalPath,
      originalFileName: 'source.jpg',
      isEdited: edits.length > 0,
    };
    const assets = {
      getByIds: vi.fn().mockResolvedValue([asset]),
      getById: vi.fn().mockResolvedValue({ ...asset, edits, faces: [] }),
      getUploadAssetIdByChecksum: vi.fn().mockResolvedValue(undefined),
    };
    const access = {
      asset: {
        checkOwnerAccess: vi.fn().mockResolvedValue(new Set([sourceId])),
        checkAlbumAccess: vi.fn().mockResolvedValue(new Set()),
        checkPartnerAccess: vi.fn().mockResolvedValue(new Set()),
      },
    };
    const storage = {
      checkFileExists: vi.fn((path: string) => Promise.resolve(files.has(path))),
      mkdirSync: vi.fn(),
      createOrOverwriteFile: vi.fn((path: string, data: Buffer) => {
        files.set(path, data);
        return Promise.resolve();
      }),
      createFile: vi.fn((path: string, data: Buffer) => {
        files.set(path, data);
        return Promise.resolve();
      }),
      rename: vi.fn((from: string, to: string) => {
        files.set(to, files.get(from)!);
        files.delete(from);
        return Promise.resolve();
      }),
      readFile: vi.fn((path: string) => Promise.resolve(files.get(path)!)),
      unlink: vi.fn((path: string) => {
        files.delete(path);
        return Promise.resolve();
      }),
      walkAllFiles: async function* () {
        /* No pre-existing collage files. */
      },
    };
    return { auth, sourceId, originalPath, files, renderer, assets, access, storage };
  }

  it('reports edited dimensions and previews the edited pixels', async () => {
    const quarterTurn = [{ action: AssetEditAction.Rotate, parameters: { angle: 90 } }];
    const { auth, sourceId, originalPath, renderer, assets, access, storage } = setup(quarterTurn);
    await halves(originalPath);
    const service = new CollageService(
      {} as never,
      assets as never,
      access as never,
      storage as never,
      {} as never,
      {} as never,
      {} as never,
      renderer,
    );

    const [source] = await service.sources(auth, [sourceId]);
    expect(source).toMatchObject({ width: 450, height: 600, originalWidth: 600, originalHeight: 450 });

    // A clockwise quarter turn moves the red left half to the top.
    const preview = await service.original(auth, sourceId);
    expect(await sharp(preview).metadata()).toMatchObject({ width: 450, height: 600 });
    expect(isRed(await pixel(preview, 225, 60))).toBe(true);
    expect(isBlue(await pixel(preview, 225, 540))).toBe(true);
  });

  it('renders a cropped photo without the pixels removed by its crop', async () => {
    const leftHalf = [{ action: AssetEditAction.Crop, parameters: { x: 0, y: 0, width: 300, height: 450 } }];
    const { auth, sourceId, originalPath, files, renderer, assets, access, storage } = setup(leftHalf);
    await halves(originalPath);
    const theme = { ...newCollageTheme(1), width: 900, height: 600, format: 'png' as const };
    const document = {
      themeId: randomUUID(),
      revisionId: randomUUID(),
      theme,
      photos: [newCollagePhoto({ id: sourceId, name: 'source.jpg', width: 300, height: 450 }, theme.frames[0], theme)],
    };
    const id = randomUUID();
    const op = {
      id,
      userId: auth.user.id,
      document,
      createdAt: new Date('2026-12-05T10:00:00Z'),
      status: 'pending',
      assetId: null as string | null,
      progress: 0,
      error: null,
    };
    const repository = {
      locked: vi.fn((_id: string, callback: () => Promise<unknown>) => callback()),
      operation: vi.fn().mockImplementation(() => Promise.resolve(op)),
      get: vi
        .fn()
        .mockResolvedValue({ id: document.themeId, ownerId: auth.user.id, published: false, definition: theme }),
      revision: vi.fn().mockResolvedValue({ id: document.revisionId }),
      updateOperation: vi.fn().mockImplementation((_id: string, fields: object) => {
        Object.assign(op, fields);
        return Promise.resolve();
      }),
      beginImport: vi.fn().mockImplementation(() => {
        op.status = 'tagging';
        return Promise.resolve(op);
      }),
      finalize: vi.fn().mockImplementation(() => {
        op.status = 'complete';
        return Promise.resolve();
      }),
      cleanupState: vi.fn().mockResolvedValue({ revisions: [], operations: [op] }),
      resources: vi.fn().mockResolvedValue([]),
    };
    const uploadAsset = vi.fn().mockResolvedValue({ id: randomUUID() });
    const service = new CollageService(
      repository as never,
      assets as never,
      access as never,
      storage as never,
      { get: vi.fn().mockResolvedValue({ quotaSizeInBytes: null, quotaUsageInBytes: 0 }) } as never,
      { uploadAsset } as never,
      { upsert: vi.fn().mockResolvedValue([{ id: randomUUID() }]), bulkTagAssets: vi.fn() } as never,
      renderer,
    );

    await expect(service.run(auth, id)).resolves.toMatchObject({ status: 'complete' });
    const bytes = files.get(uploadAsset.mock.calls[0][2].originalPath)!;
    const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
    expect(info).toMatchObject({ width: 900, height: 600 });

    // The whole frame shows the kept red half; the cropped-out blue half never appears.
    const frame = theme.frames[0];
    let red = 0;
    for (let y = Math.ceil(frame.y * 600) + 4; y < Math.floor((frame.y + frame.height) * 600) - 4; y += 7) {
      for (let x = Math.ceil(frame.x * 900) + 4; x < Math.floor((frame.x + frame.width) * 900) - 4; x += 7) {
        const offset = (y * info.width + x) * info.channels;
        const rgb = [...data.subarray(offset, offset + 3)];
        expect(isBlue(rgb)).toBe(false);
        if (isRed(rgb)) red++;
      }
    }
    expect(red).toBeGreaterThan(100);
  });
});
