/* eslint-disable @typescript-eslint/require-await, unicorn/prefer-iterator-to-array, unicorn/prefer-iterator-helpers -- in-memory async repository mocks */
import { newCollageTheme } from '@immich/sdk';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageCore } from 'src/cores/storage.core.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import { CollageService } from 'src/services/collage.service.js';

const sharedPath = (id: string) => join('/collage-test-data', 'collage-backgrounds', 'shared', `${id}.png`);

describe('server collage background spaces', () => {
  const owner = randomUUID(),
    other = randomUUID();
  const auth = (id = owner, isAdmin = false) => ({ user: { id, isAdmin } }) as AuthDto;
  type Resource = {
    id: string;
    ownerId: string | null;
    name: string;
    category: string;
    builtin: string | null;
    sourceId: string | null;
  };
  let resources: Map<string, Resource>, files: Map<string, Buffer>, used: Set<string>, png: Buffer, thumb: Buffer;
  let repository: any, storage: any, service: CollageService;
  const privatePath = (id: string) => join('/collage-test-data', 'collage-backgrounds', 'users', owner, `${id}.png`);
  const legacyPath = (id: string) => join('/collage-test-data', 'collage-themes', owner, 'resources', `${id}.png`);
  beforeEach(async () => {
    StorageCore.setMediaLocation('/collage-test-data');
    png = await sharp({ create: { width: 300, height: 225, channels: 3, background: '#dadada' } })
      .png()
      .toBuffer();
    thumb = await sharp(png).resize(240, 180).webp().toBuffer();
    resources = new Map();
    files = new Map();
    used = new Set();
    repository = {
      locked: vi.fn(async (_id: string, run: () => Promise<unknown>) => run()),
      resource: vi.fn(async (id: string) => resources.get(id)),
      resources: vi.fn(async (user: string) =>
        [...resources.values()].filter((r) => r.ownerId === null || r.ownerId === user),
      ),
      allResources: vi.fn(async () => [...resources.values()]),
      addResource: vi.fn(
        async (
          id: string,
          ownerId: string | null,
          name = 'Fond personnel',
          category = 'personal',
          builtin: string | null = null,
          sourceId: string | null = null,
        ) => {
          resources.set(id, { id, ownerId, name, category, builtin, sourceId });
        },
      ),
      sharedCopy: vi.fn(async (id: string) =>
        [...resources.values()].find((r) => r.sourceId === id && r.ownerId === null),
      ),
      resourceIsUsed: vi.fn(async (id: string) => used.has(id)),
      removeResource: vi.fn(async (id: string, user: string) => {
        if (resources.get(id)?.ownerId === user) resources.delete(id);
      }),
      renameResource: vi.fn(async (id: string, user: string, name: string) => {
        const r = resources.get(id);
        if (r?.ownerId === user) r.name = name;
      }),
      accessible: vi.fn(async () => []),
      cleanupState: vi.fn(async () => ({ revisions: [], operations: [] })),
      get: vi.fn(),
    };
    storage = {
      mkdirSync: vi.fn(),
      checkFileExists: vi.fn(async (path: string) => files.has(path)),
      readFile: vi.fn(async (path: string) => {
        if (files.has(path)) return files.get(path)!;
        if (path.includes('resources/collage-backgrounds/')) return path.endsWith('.webp') ? thumb : png;
        throw Object.assign(new Error('Missing file'), { code: 'ENOENT' });
      }),
      createFile: vi.fn(async (path: string, bytes: Buffer) => {
        if (files.has(path)) throw Object.assign(new Error('Exists'), { code: 'EEXIST' });
        files.set(path, bytes);
      }),
      unlink: vi.fn(async (path: string) => {
        files.delete(path);
      }),
      stat: vi.fn(async (path: string) => ({ size: files.get(path)?.length ?? 0, mtimeMs: Date.now() - 172_800_000 })),
      async *walkAllFiles(root: string) {
        for (const file of files.keys()) if (file.startsWith(root + '/')) yield file;
      },
      removeEmptyDirs: vi.fn(async () => {}),
    };
    service = new CollageService(
      repository,
      {} as never,
      {} as never,
      storage,
      { get: async () => ({ quotaSizeInBytes: null, quotaUsageInBytes: 0 }) } as never,
      {} as never,
      {} as never,
      {} as never,
    );
  });
  const upload = async (service: CollageService, png: Buffer, user = owner) =>
    service.addResource(auth(user), `data:image/png;base64,${png.toString('base64')}`, 'Mon fond');
  it('initializes 16 shared originals and previews without overwriting existing artwork', async () => {
    await service.initializeBackgrounds();
    expect(resources.size).toBe(16);
    expect([...resources.values()].every((r) => r.ownerId === null)).toBe(true);
    expect([...files.keys()].filter((p) => p.includes('/shared/') && p.endsWith('.png'))).toHaveLength(16);
    const first = [...resources.keys()][0];
    files.set(sharedPath(first), Buffer.from('keep server artwork'));
    const second = new CollageService(
      repository,
      {} as never,
      {} as never,
      storage,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    await second.initializeBackgrounds();
    expect(files.get(sharedPath(first))?.toString()).toBe('keep server artwork');
    expect(resources.size).toBe(16);
  });
  it('lists only shared images and the connected user’s private images, and denies cross-user reads', async () => {
    const own = await upload(service, png),
      foreign = await upload(service, png, other);
    const list = await service.backgrounds(auth());
    expect(list.filter((b) => b.scope === 'shared')).toHaveLength(16);
    expect(list.filter((b) => b.scope === 'private').map((b) => b.id)).toEqual([own.id]);
    expect(list.some((b) => b.id === foreign.id)).toBe(false);
    expect(files.has(privatePath(own.id))).toBe(true);
    await expect(service.resourceBytes(auth(other), own.id)).rejects.toThrow('Fond introuvable');
    await expect(service.backgroundPreview(auth(other), own.id)).rejects.toThrow('Fond introuvable');
    await expect(service.resourceBytes({ ...auth(), sharedLink: {} } as AuthDto, own.id)).rejects.toThrow(
      'Connexion requise',
    );
  });
  it('migrates legacy resource locations with stable IDs and preserves portable theme exports', async () => {
    const id = randomUUID();
    await repository.addResource(id, owner, 'Ancien fond');
    files.set(legacyPath(id), png);
    const theme = {
      ...newCollageTheme(1),
      background: {
        color: '#ffffff',
        fit: 'cover' as 'contain' | 'cover' | 'repeat',
        resourceId: id as string | undefined,
      },
    };
    repository.get.mockResolvedValue({ id: randomUUID(), ownerId: owner, definition: theme });
    await service.initializeBackgrounds();
    expect(files.get(privatePath(id))).toEqual(png);
    expect(files.get(legacyPath(id))).toEqual(png);
    const exported = await service.exportTheme(auth(), randomUUID());
    expect(exported.definition.background.resourceId).toBe(id);
    expect(exported.resources[0]).toEqual({ id, data: `data:image/png;base64,${png.toString('base64')}` });
    const preview = await sharp(await service.backgroundPreview(auth(), id)).metadata();
    expect(preview.format).toBe('webp');
  });
  it('renames only owned private backgrounds and protects used images from deletion', async () => {
    const { id } = await upload(service, png);
    await expect(service.renameBackground(auth(other), id, 'Stolen')).rejects.toThrow('Fond personnel introuvable');
    await service.renameBackground(auth(), id, 'Renommé');
    expect(resources.get(id)?.name).toBe('Renommé');
    used.add(id);
    await expect(service.removeBackground(auth(), id)).rejects.toThrow('utilisé');
    expect(files.has(privatePath(id))).toBe(true);
    const backgrounds = await service.backgrounds(auth());
    expect(backgrounds.find((b) => b.id === id)?.inUse).toBe(true);
    await expect(service.removeBackground(auth(other), id)).rejects.toThrow('Fond personnel introuvable');
    used.delete(id);
    await service.removeBackground(auth(), id);
    expect(resources.has(id)).toBe(false);
    expect(files.has(privatePath(id))).toBe(false);
  });
  it('allows only an administrator to publish an independent shared copy and keeps the original private', async () => {
    const { id } = await upload(service, png);
    await expect(service.publishBackground(auth(), id)).rejects.toThrow();
    await expect(service.publishBackground(auth(other, true), id)).rejects.toThrow('Fond personnel introuvable');
    const shared = await service.publishBackground(auth(owner, true), id);
    expect(shared.id).not.toBe(id);
    expect(shared.scope).toBe('shared');
    expect(resources.get(id)?.ownerId).toBe(owner);
    expect(await service.resourceBytes(auth(other), shared.id)).toEqual(png);
    await expect(service.resourceBytes(auth(other), id)).rejects.toThrow('Fond introuvable');
    const republished = await service.publishBackground(auth(owner, true), id);
    expect(republished.id).toBe(shared.id);
  });
  it('keeps unused registered personal backgrounds beyond the old 24-hour cleanup period', async () => {
    const { id } = await upload(service, png);
    await upload(service, png);
    expect(resources.has(id)).toBe(true);
    expect(files.has(privatePath(id))).toBe(true);
    await expect(service.addResource(auth(), 'data:image/png;base64,PHN2Zz48L3N2Zz4=')).rejects.toThrow('illisible');
  });
  it('publishes a theme using an independent common background and returns its new revision', async () => {
    const { id } = await upload(service, png);
    const theme = {
      id: randomUUID(),
      ownerId: owner,
      revisionId: randomUUID(),
      published: false,
      definition: {
        ...newCollageTheme(1),
        background: {
          color: '#ffffff',
          fit: 'cover' as 'contain' | 'cover' | 'repeat',
          resourceId: id as string | undefined,
        },
      },
    };
    repository.get.mockImplementation(async () => theme);
    repository.publish = vi.fn(async (_id: string, published: boolean) => {
      theme.published = published;
    });
    vi.spyOn(service, 'writeTheme').mockImplementation(async (_auth, input) => {
      theme.definition = input.definition as typeof theme.definition;
      theme.revisionId = randomUUID();
      return { ...theme, rating: 0, uses: 0, weeklyUses: 0, group: 'other' as const };
    });
    const previousRevision = theme.revisionId;
    const published = await service.publish(auth(owner, true), theme.id, true);
    expect(published.published).toBe(true);
    expect(published.revisionId).not.toBe(previousRevision);
    expect(published.definition.background.resourceId).not.toBe(id);
    expect(resources.get(published.definition.background.resourceId!)?.ownerId).toBeNull();
    expect(resources.get(id)?.ownerId).toBe(owner);
  });
});
