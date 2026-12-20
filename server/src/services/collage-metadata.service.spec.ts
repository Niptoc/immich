import { newCollagePhoto, newCollageTheme } from '@immich/sdk';
import { ExifTool } from 'exiftool-vendored';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { AssetType } from 'src/enum.js';
import { ImmichTags } from 'src/repositories/metadata.repository.js';
import { CollageService } from 'src/services/collage.service.js';
import { firstDateTime } from 'src/services/metadata.service.js';

describe('creation metadata of new collage photos', () => {
  const exiftool = new ExifTool({ maxProcs: 1 });
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'collage-metadata-'));
    vi.spyOn(StorageCore, 'getMediaLocation').mockReturnValue(folder);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(folder, { recursive: true, force: true });
  });
  afterAll(async () => {
    await exiftool.end();
  });

  async function generate(format: 'jpeg' | 'png', createdAt: Date, interruptTagging = false) {
    const auth = { user: { id: randomUUID() } } as AuthDto;
    const sourceId = randomUUID(),
      assetId = randomUUID(),
      id = randomUUID();
    const originalPath = join(folder, 'source.jpg');
    await sharp({ create: { width: 600, height: 450, channels: 3, background: '#123456' } })
      .withExif({
        IFD0: { Make: 'Source camera' },
        IFD2: { DateTimeOriginal: '2001:02:03 04:05:06' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 0/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '2/1 0/1 0/1' },
      })
      .jpeg()
      .toFile(originalPath);
    const theme = { ...newCollageTheme(1), width: 900, height: 600, format };
    const document = {
      themeId: randomUUID(),
      revisionId: randomUUID(),
      theme,
      photos: [newCollagePhoto({ id: sourceId, name: 'source.jpg', width: 600, height: 450 }, theme.frames[0], theme)],
    };
    const op = {
      id,
      userId: auth.user.id,
      document,
      createdAt,
      status: 'pending',
      assetId: null as string | null,
      progress: 0,
      error: null,
    };
    const files = new Map<string, Buffer>();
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
        op.progress = 100;
        return Promise.resolve();
      }),
      cleanupState: vi.fn().mockResolvedValue({ revisions: [], operations: [op] }),
      resources: vi.fn().mockResolvedValue([]),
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
      async *walkAllFiles() {
        /* No pre-existing collage files. */
      },
    };
    const uploadAsset = vi.fn().mockResolvedValue({ id: assetId });
    const bulkTagAssets = vi.fn().mockResolvedValue(undefined);
    if (interruptTagging) bulkTagAssets.mockRejectedValueOnce(new Error('Retry tagging'));
    const service = new CollageService(
      repository as never,
      {
        getByIds: vi
          .fn()
          .mockResolvedValue([{ id: sourceId, type: AssetType.Image, originalPath, originalFileName: 'source.jpg' }]),
        getUploadAssetIdByChecksum: vi.fn().mockResolvedValue(undefined),
      } as never,
      {
        asset: {
          checkOwnerAccess: vi.fn().mockResolvedValue(new Set([sourceId])),
          checkAlbumAccess: vi.fn().mockResolvedValue(new Set()),
          checkPartnerAccess: vi.fn().mockResolvedValue(new Set()),
        },
      } as never,
      storage as never,
      { get: vi.fn().mockResolvedValue({ quotaSizeInBytes: null, quotaUsageInBytes: 0 }) } as never,
      { uploadAsset } as never,
      { upsert: vi.fn().mockResolvedValue([{ id: randomUUID() }]), bulkTagAssets } as never,
      {} as never,
    );
    if (interruptTagging) await expect(service.run(auth, id)).rejects.toThrow('Retry tagging');
    await expect(service.run(auth, id)).resolves.toMatchObject({ status: 'complete', assetId });
    expect(uploadAsset).toHaveBeenCalledTimes(1);
    const [, dto, uploaded] = uploadAsset.mock.calls[0];
    const bytes = files.get(uploaded.originalPath)!;
    const outputPath = join(folder, `result.${format === 'jpeg' ? 'jpg' : 'png'}`);
    await writeFile(outputPath, bytes);
    const tags = (await exiftool.read(outputPath)) as ImmichTags & { OffsetTimeOriginal?: string; Software?: string };
    return { tags, metadata: await sharp(bytes).metadata(), dto, id };
  }

  for (const format of ['jpeg', 'png'] as const) {
    it.each(['2026-03-29T01:30:45.123Z', '2026-10-25T02:30:45.678+01:00'])(
      `embeds creation time and UTC offset in ${format}: %s`,
      async (timestamp) => {
        const createdAt = new Date(timestamp);
        const { tags, metadata, dto, id } = await generate(format, createdAt);
        expect(dto).toMatchObject({ fileCreatedAt: createdAt, fileModifiedAt: createdAt });
        expect(firstDateTime(tags)?.dateTime.toDateTime().toMillis()).toBe(createdAt.getTime());
        expect(tags.OffsetTimeOriginal).toBe('+00:00');
        expect(tags.Software).toBe('Immich');
        expect(tags.GPSLatitude).toBeUndefined();
        expect(tags.GPSLongitude).toBeUndefined();
        expect(tags.Make).toBeUndefined();
        expect(metadata).toMatchObject({ format, width: 900, height: 600, density: 300 });
        expect(metadata.xmp?.toString()).toContain(`xmp:CreateDate="${createdAt.toISOString()}"`);
        expect(metadata.xmp?.toString()).toContain(`collage:operation="${id}"`);
        expect(metadata.exif?.includes(Buffer.from('2001:02:03'))).toBe(false);
      },
    );
    it(`keeps the creation date and avoids a second upload when a ${format} save resumes`, async () => {
      const createdAt = new Date('2025-01-02T03:04:05.321Z');
      const { tags, dto } = await generate(format, createdAt, true);
      expect(firstDateTime(tags)?.dateTime.toDateTime().toMillis()).toBe(createdAt.getTime());
      expect(dto.fileCreatedAt).toEqual(createdAt);
    });
  }
});
