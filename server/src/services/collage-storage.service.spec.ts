import { airyCollageLayouts, newCollageTheme } from '@immich/sdk';
import { ConflictException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { StorageFolder } from 'src/enum.js';
import { CollageService } from 'src/services/collage.service.js';

const BUILT_INS = ['hero', 'grid', 'columns', 'portrait', 'blank', ...airyCollageLayouts];

describe('collage storage maintenance', () => {
  const media = '/media';
  const auth = { user: { id: randomUUID(), isAdmin: false } } as AuthDto;
  beforeEach(() => {
    vi.spyOn(StorageCore, 'getMediaLocation').mockReturnValue(media);
  });
  afterEach(() => vi.restoreAllMocks());

  function service(repository: object, storage: object = {}) {
    return new CollageService(
      { locked: vi.fn((_id: string, run: () => Promise<unknown>) => run()), ...repository } as never,
      {} as never,
      {} as never,
      storage as never,
      { get: vi.fn().mockResolvedValue({ quotaSizeInBytes: null, quotaUsageInBytes: 0 }) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  it('declares collage backgrounds as a storage folder, so backups and mount checks include it', () => {
    expect(Object.values(StorageFolder)).toContain('collage-backgrounds');
    expect(StorageCore.getBaseFolder(StorageFolder.CollageBackgrounds)).toBe(join(media, 'collage-backgrounds'));
  });

  it('never recreates a built-in theme the user deleted', async () => {
    const builtinKeys = vi.fn().mockResolvedValue(new Set(BUILT_INS));
    const sut = service({ builtinKeys });
    const write = vi.spyOn(sut, 'writeTheme');
    await (sut as unknown as { seed: (auth: AuthDto) => Promise<void> }).seed(auth);
    expect(builtinKeys).toHaveBeenCalledWith(auth.user.id);
    expect(write).not.toHaveBeenCalled();
  });

  it('seeds only the missing built-ins', async () => {
    const sut = service({ builtinKeys: vi.fn().mockResolvedValue(new Set(BUILT_INS.filter((key) => key !== 'grid'))) });
    const write = vi.spyOn(sut, 'writeTheme').mockResolvedValue(undefined);
    await (sut as unknown as { seed: (auth: AuthDto) => Promise<void> }).seed(auth);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][3]).toBe('grid');
  });

  it('opens the catalogue even when seeding is blocked by another tab', async () => {
    const sut = service({
      builtinKeys: vi.fn().mockResolvedValue(new Set()),
      accessible: vi.fn().mockResolvedValue([]),
      uses: vi.fn().mockResolvedValue([]),
      ratings: vi.fn().mockResolvedValue([]),
    });
    vi.spyOn(sut, 'sources').mockResolvedValue([]);
    vi.spyOn(sut, 'writeTheme').mockRejectedValue(new ConflictException('Une écriture de collage est en cours.'));
    await expect(sut.open(auth, [])).resolves.toMatchObject({ themes: [] });
  });

  it('saves a theme without copying its background into the revision', async () => {
    const resourceId = randomUUID();
    const background = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#4a6' } })
      .png()
      .toBuffer();
    const definition = { ...newCollageTheme(2), background: { color: '#ffffff', fit: 'cover' as const, resourceId } };
    const created: string[] = [];
    const storage = {
      checkFileExists: vi.fn().mockResolvedValue(true),
      readFile: vi.fn().mockResolvedValue(background),
      mkdirSync: vi.fn(),
      createFile: vi.fn((path: string) => {
        created.push(path.replaceAll('\\', '/'));
        return Promise.resolve();
      }),
      walkAllFiles: async function* () {
        /* Empty storage. */
      },
      removeEmptyDirs: vi.fn(),
      unlinkDir: vi.fn(),
    };
    const sut = service(
      {
        resource: vi.fn().mockResolvedValue({ id: resourceId, ownerId: auth.user.id }),
        cleanupState: vi.fn().mockResolvedValue({ revisions: [], operations: [] }),
        resources: vi.fn().mockResolvedValue([]),
        save: vi.fn().mockResolvedValue(true),
        get: vi
          .fn()
          .mockImplementation((id: string) =>
            Promise.resolve({ id, ownerId: auth.user.id, published: false, revisionId: randomUUID(), definition }),
          ),
      },
      storage,
    );
    await sut.writeTheme(auth, { definition });
    expect(created.some((path) => path.endsWith('/theme.json'))).toBe(true);
    expect(created.some((path) => path.endsWith('/preview.webp'))).toBe(true);
    expect(created.some((path) => path.includes('/resources/'))).toBe(false);
  });

  it('reclaims files of earlier revisions and old background copies, keeping the current preview', async () => {
    const themeId = randomUUID(),
      current = randomUUID(),
      previous = randomUUID(),
      resourceId = randomUUID();
    const root = StorageCore.getFolderLocation(StorageFolder.CollageThemes, auth.user.id);
    const folder = StorageCore.getNestedPath(StorageFolder.CollageThemes, auth.user.id, themeId);
    const files = [
      join(folder, 'revisions', current, 'preview.webp'),
      join(folder, 'revisions', current, 'resources', `${resourceId}.png`),
      join(folder, 'revisions', previous, 'preview.webp'),
      join(folder, 'revisions', previous, 'resources', `${resourceId}.png`),
    ];
    expect(files.every((path) => path.startsWith(root))).toBe(true);
    const unlink = vi.fn().mockResolvedValue(undefined);
    const definition = newCollageTheme(2);
    const sut = service(
      {
        cleanupState: vi.fn().mockResolvedValue({
          revisions: [
            { id: current, definition, deletedAt: null, currentRevisionId: current },
            { id: previous, definition, deletedAt: null, currentRevisionId: current },
          ],
          operations: [],
        }),
        resources: vi.fn().mockResolvedValue([]),
        addResource: vi.fn(),
      },
      {
        walkAllFiles: async function* (scanRoot: string) {
          if (scanRoot === root) yield* files;
        },
        stat: vi.fn().mockResolvedValue({ mtimeMs: Date.now() - 2 * 86_400_000, size: 7 * 1024 * 1024 }),
        unlink,
        checkFileExists: vi.fn().mockResolvedValue(false),
        mkdirSync: vi.fn(),
        createFile: vi.fn(),
      },
    );
    const background = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
      .png()
      .toBuffer();
    await sut.addResource(auth, `data:image/png;base64,${background.toString('base64')}`);
    expect(unlink.mock.calls.map(([path]) => path)).toEqual([files[1], files[2], files[3]]);
  });
});
