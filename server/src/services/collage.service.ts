import {
  airyCollageLayouts,
  collageBuiltInBackgrounds,
  collageFrames,
  collageImageTransform,
  collageStickers,
  collageSvg,
  collageWarnings,
  newCollageTheme,
  type CollageBackgroundItem,
  type CollageCatalog,
  type CollageDocument,
  type CollageSource,
  type CollageThemeItem,
} from '@immich/sdk';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { StorageCore } from 'src/cores/storage.core.js';
import { OnEvent } from 'src/decorators.js';
import type { AuthDto } from 'src/dtos/auth.dto.js';
import {
  CollageDocumentSchema,
  CollageImportDto,
  CollageStartDto,
  CollageThemeSaveDto,
  CollageThemeSchema,
} from 'src/dtos/collage.dto.js';
import type { AssetEditActionItem } from 'src/dtos/editing.dto.js';
import { AssetType, Permission, StorageFolder } from 'src/enum.js';
import { AccessRepository } from 'src/repositories/access.repository.js';
import { AssetRepository } from 'src/repositories/asset.repository.js';
import { CollageRepository } from 'src/repositories/collage.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { StorageRepository } from 'src/repositories/storage.repository.js';
import { UserRepository } from 'src/repositories/user.repository.js';
import { AssetMediaService } from 'src/services/asset-media.service.js';
import { TagService } from 'src/services/tag.service.js';
import { requireAccess } from 'src/utils/access.js';
import { getOutputDimensions, transformFaceBoundingBox } from 'src/utils/transform.js';

const INPUT_PIXELS = 100_000_000;
const sha = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');
const dataUrl = (input: Buffer) => `data:image/png;base64,${input.toString('base64')}`;
const rawInput = ({ width, height, channels }: { width: number; height: number; channels: number }) => ({
  width,
  height,
  channels: channels as 1 | 2 | 3 | 4,
});
const stickerMap = Object.fromEntries(collageStickers.map((s) => [s.id, s]));

/** A selected photo as displayed in Immich: its saved edits apply, in the oriented original's space. */
type CollageInputSource = CollageSource & {
  originalPath: string;
  edits: AssetEditActionItem[];
  originalWidth: number;
  originalHeight: number;
};

/** Only our escaped scene and decoded PNGs reach this SVG loader; never an uploaded SVG. */
export function collageScene(
  document: CollageDocument,
  sources: Array<CollageSource & { url: string }>,
  background?: string,
  neutral = false,
) {
  const { width, height } = document.theme;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width * height > 32_000_000
  )
    throw new BadRequestException('32 mégapixels maximum.');
  if (
    [...sources.map((s) => s.url), ...(background ? [background] : [])].some(
      (url) => !url.startsWith('data:image/png;base64,'),
    )
  )
    throw new BadRequestException('Le rendu accepte uniquement les images PNG décodées.');
  // libxml's attribute-size limit also rejects legitimate large PNG data URLs.
  // Remove it only for generated XML. Original decodes keep INPUT_PIXELS and all
  // normal safety flags; this loader still enforces the 32 MP output limit.
  return sharp(Buffer.from(collageSvg(document, sources, background, stickerMap, neutral)), {
    unlimited: true,
    limitInputPixels: 32_000_000,
  });
}

export function rankCollageThemes(
  themes: CollageThemeItem[],
  dates: Map<string, { lastUsed: Date | string | null; weeklyLastUsed: Date | string | null }>,
) {
  const recent = (value: Date | string | null | undefined) => (value ? new Date(value).getTime() : 0);
  const personal = themes
    .filter((t) => t.uses > 0)
    .toSorted(
      (a, b) =>
        b.uses - a.uses ||
        recent(dates.get(b.id)?.lastUsed) - recent(dates.get(a.id)?.lastUsed) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 3);
  const used = new Set(personal.map((t) => t.id));
  const weekly = themes
    .filter((t) => t.published && t.weeklyUses > 0 && !used.has(t.id))
    .toSorted(
      (a, b) =>
        b.weeklyUses - a.weeklyUses ||
        recent(dates.get(b.id)?.weeklyLastUsed) - recent(dates.get(a.id)?.weeklyLastUsed) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 3);
  for (const t of weekly) used.add(t.id);
  const others = themes
    .filter((t) => !used.has(t.id))
    .toSorted((a, b) => a.definition.name.localeCompare(b.definition.name, 'fr') || a.id.localeCompare(b.id));
  return [
    ...personal.map((t) => ({ ...t, group: 'personal' as const })),
    ...weekly.map((t) => ({ ...t, group: 'weekly' as const })),
    ...others.map((t) => ({ ...t, group: 'other' as const })),
  ];
}

@Injectable()
export class CollageService {
  private rendering = 0;
  private backgroundsReady?: Promise<void>;
  constructor(
    private repository: CollageRepository,
    private assets: AssetRepository,
    private access: AccessRepository,
    private storage: StorageRepository,
    private users: UserRepository,
    private media: AssetMediaService,
    private tags: TagService,
    private renderer: MediaRepository,
  ) {}

  private authenticated(auth: AuthDto) {
    if (auth.sharedLink) throw new ForbiddenException('Connexion requise.');
  }
  private folder(ownerId: string, id: string) {
    return StorageCore.getNestedPath(StorageFolder.CollageThemes, ownerId, id);
  }
  private resourcePath(ownerId: string, id: string) {
    return join(StorageCore.getBaseFolder(StorageFolder.CollageBackgrounds), 'users', ownerId, `${id}.png`);
  }
  private backgroundPath(ownerId: string | null, id: string) {
    return ownerId === null
      ? join(StorageCore.getBaseFolder(StorageFolder.CollageBackgrounds), 'shared', `${id}.png`)
      : this.resourcePath(ownerId, id);
  }
  private async exclusiveFile(path: string, bytes: Buffer) {
    this.storage.mkdirSync(dirname(path));
    try {
      await this.storage.createFile(path, bytes);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  private async migrateBackground(resource: { id: string; ownerId: string | null }) {
    const path = this.backgroundPath(resource.ownerId, resource.id);
    if (resource.ownerId && !(await this.storage.checkFileExists(path))) {
      const legacy = join(
        StorageCore.getFolderLocation(StorageFolder.CollageThemes, resource.ownerId),
        'resources',
        `${resource.id}.png`,
      );
      if (await this.storage.checkFileExists(legacy))
        await this.exclusiveFile(path, await this.storage.readFile(legacy));
    }
    return path;
  }
  @OnEvent({ name: 'AppBootstrap' })
  async initializeBackgrounds() {
    this.backgroundsReady ??= this.initializeBackgroundStorage().catch((error) => {
      this.backgroundsReady = undefined;
      throw error;
    });
    return this.backgroundsReady;
  }
  private async initializeBackgroundStorage() {
    for (let attempt = 0; attempt < 24; attempt++) {
      const initialized = await this.repository.locked('background-bootstrap', async () => {
        const root = StorageCore.getBaseFolder(StorageFolder.CollageBackgrounds);
        this.storage.mkdirSync(join(root, 'shared'));
        this.storage.mkdirSync(join(root, 'users'));
        for (const item of collageBuiltInBackgrounds) {
          const digest = sha(`collage-background:${item.id}`);
          const id = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
          const path = this.backgroundPath(null, id);
          const bundled = join(
            fileURLToPath(new URL('../../resources/collage-backgrounds/', import.meta.url)),
            item.id,
          );
          if (!(await this.storage.checkFileExists(path)))
            await this.exclusiveFile(path, await this.storage.readFile(`${bundled}.png`));
          if (!(await this.storage.checkFileExists(path.replace(/\.png$/, '.webp'))))
            await this.exclusiveFile(path.replace(/\.png$/, '.webp'), await this.storage.readFile(`${bundled}.webp`));
          if (!(await this.repository.resource(id)))
            await this.repository.addResource(id, null, item.name, item.category, item.id);
        }
        for (const resource of await this.repository.allResources())
          if (resource.ownerId) await this.migrateBackground(resource);
        return true;
      });
      if (initialized) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new ConflictException('Initialisation des fonds en cours. Réessayez.');
  }
  private backgroundItem(
    resource: { id: string; ownerId: string | null; name: string; category: string; builtin: string | null },
    inUse = false,
  ): CollageBackgroundItem {
    return {
      id: resource.id,
      name: resource.name,
      category: resource.category,
      builtin: resource.builtin,
      scope: resource.ownerId === null ? 'shared' : 'private',
      inUse,
    };
  }
  async backgrounds(auth: AuthDto): Promise<CollageBackgroundItem[]> {
    this.authenticated(auth);
    await this.initializeBackgrounds();
    const resources = await this.repository.resources(auth.user.id);
    return Promise.all(
      resources.map(async (resource) =>
        this.backgroundItem(resource, resource.ownerId !== null && (await this.repository.resourceIsUsed(resource.id))),
      ),
    );
  }
  async backgroundPreview(auth: AuthDto, id: string) {
    const resource = await this.resource(auth, id),
      path = await this.migrateBackground(resource),
      thumbnail = path.replace(/\.png$/, '.webp');
    if (await this.storage.checkFileExists(thumbnail)) return this.storage.readFile(thumbnail);
    // Generate older uploads lazily; no private bytes enter a public/static path.
    return sharp(await this.storage.readFile(path), { limitInputPixels: 32_000_000 })
      .resize({ width: 240, height: 180, fit: 'inside' })
      .webp({ quality: 75 })
      .toBuffer();
  }
  private async ownBackground(auth: AuthDto, id: string) {
    this.authenticated(auth);
    const resource = await this.repository.resource(id);
    if (!resource || resource.ownerId !== auth.user.id) throw new NotFoundException('Fond personnel introuvable.');
    return resource;
  }
  async renameBackground(auth: AuthDto, id: string, name: string) {
    await this.ownBackground(auth, id);
    await this.repository.renameResource(id, auth.user.id, name);
  }
  async removeBackground(auth: AuthDto, id: string) {
    await this.ownBackground(auth, id);
    const removed = await this.repository.locked(`storage:${auth.user.id}`, async () => {
      await this.ownBackground(auth, id);
      if (await this.repository.resourceIsUsed(id))
        throw new ConflictException('Ce fond est utilisé par un thème ou un collage en cours.');
      await this.repository.removeResource(id, auth.user.id);
      const path = this.resourcePath(auth.user.id, id);
      await this.storage.unlink(path);
      await this.storage.unlink(path.replace(/\.png$/, '.webp'));
      await this.storage.unlink(
        join(StorageCore.getFolderLocation(StorageFolder.CollageThemes, auth.user.id), 'resources', `${id}.png`),
      );
      return true;
    });
    if (!removed) throw new ConflictException('Une écriture de collage est en cours. Réessayez.');
  }
  async publishBackground(auth: AuthDto, id: string): Promise<CollageBackgroundItem> {
    this.authenticated(auth);
    if (!auth.user.isAdmin) throw new ForbiddenException();
    const source = await this.ownBackground(auth, id);
    const result = await this.repository.locked(`background-publication:${id}`, async () => {
      const existing = await this.repository.sharedCopy(id);
      if (existing) return this.backgroundItem(existing);
      const bytes = await this.resourceBytes(auth, id),
        sharedId = randomUUID(),
        path = this.backgroundPath(null, sharedId);
      await this.exclusiveFile(path, bytes);
      try {
        await this.repository.addResource(sharedId, null, source.name, source.category, null, id);
      } catch (error) {
        await this.storage.unlink(path);
        throw error;
      }
      return {
        id: sharedId,
        name: source.name,
        category: source.category,
        scope: 'shared' as const,
        builtin: null,
        inUse: false,
      };
    });
    if (!result) throw new ConflictException('Publication en cours. Réessayez.');
    return result;
  }
  private async writeWithinBudget<T>(auth: AuthDto, bytes: number, files: number, write: () => Promise<T>) {
    const result = await this.repository.locked(`storage:${auth.user.id}`, async () => {
      const root = StorageCore.getFolderLocation(StorageFolder.CollageThemes, auth.user.id);
      const { revisions, operations } = await this.repository.cleanupState(auth.user.id);
      // Only the current revision's files are read (its preview). Earlier revisions keep their
      // database rows for operations and usage history, but their files are reclaimable.
      const revisionIds = new Set(
        revisions.filter((r) => !r.deletedAt && r.id === r.currentRevisionId).map((r) => r.id),
      );
      const liveOperations = operations.filter((o) => !['complete', 'cancelled'].includes(o.status));
      const operationIds = new Set(liveOperations.map((o) => o.id));
      const ownResources = await this.repository.resources(auth.user.id);
      const resources = new Set([
        ...ownResources.filter((r) => r.ownerId === auth.user.id).map((r) => r.id),
        ...revisions.filter((r) => !r.deletedAt).map((r) => r.definition.background.resourceId),
        ...liveOperations.map((o) => o.document.theme.background.resourceId),
      ]);
      let total = bytes,
        count = files;
      for (const scanRoot of [
        root,
        join(StorageCore.getBaseFolder(StorageFolder.CollageBackgrounds), 'users', auth.user.id),
      ])
        for await (const path of this.storage.walkAllFiles(scanRoot)) {
          const stat = await this.storage.stat(path).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return;
            throw error;
          });
          if (!stat) continue;
          const local = relative(scanRoot, path).replaceAll('\\', '/');
          const resource = /^(?:resources\/)?([\da-f-]{36})\.(?:png|webp)$/i.exec(local)?.[1];
          const revision = /^[\da-f]{2}\/[\da-f]{2}\/[\da-f-]{36}\/revisions\/([\da-f-]{36})\//i.exec(local)?.[1];
          const operation = /^operations\/([\da-f-]{36})\//i.exec(local)?.[1];
          // Older releases copied the background into each revision; nothing reads these copies.
          const revisionCopy = /\/revisions\/[\da-f-]{36}\/resources\//i.test(`/${local}`);
          if (
            stat.mtimeMs < Date.now() - 86_400_000 &&
            ((resource && !resources.has(resource)) ||
              (revision && (!revisionIds.has(revision) || revisionCopy)) ||
              (operation && !operationIds.has(operation)))
          ) {
            await this.storage.unlink(path);
            if (resource) await this.repository.removeResource(resource, auth.user.id);
            continue;
          }
          total += stat.size;
          count++;
          if (total > 512 * 1024 * 1024 || count > 2048)
            throw new BadRequestException(
              'Stockage des collages saturé (512 Mo ou 2 048 fichiers). Nettoyez les créations inutilisées.',
            );
        }
      if (await this.storage.checkFileExists(root)) await this.storage.removeEmptyDirs(root);
      const user = await this.users.get(auth.user.id, {});
      if (!user) throw new ForbiddenException();
      if (user.quotaSizeInBytes !== null && total + user.quotaUsageInBytes > user.quotaSizeInBytes)
        throw new BadRequestException('Le quota de stockage ne permet pas cette création.');
      return { value: await write() };
    });
    if (!result) throw new ConflictException('Une écriture de collage est en cours. Réessayez.');
    return result.value;
  }
  private async theme(auth: AuthDto, id: string) {
    this.authenticated(auth);
    const item = await this.repository.get(id, auth.user.id);
    if (!item) throw new NotFoundException('Thème introuvable.');
    return item;
  }
  private async ownTheme(auth: AuthDto, id: string) {
    const t = await this.theme(auth, id);
    if (t.ownerId !== auth.user.id || (t.published && !auth.user.isAdmin))
      throw new ForbiddenException('Créez une copie privée pour modifier ce thème.');
    return t;
  }

  async sources(auth: AuthDto, ids: string[]): Promise<CollageInputSource[]> {
    this.authenticated(auth);
    if (ids.length === 0 || ids.length > 10 || new Set(ids).size !== ids.length)
      throw new BadRequestException('Sélectionnez entre 1 et 10 photos distinctes.');
    await requireAccess(this.access, { auth, permission: Permission.AssetDownload, ids });
    const assets = await this.assets.getByIds(ids);
    const result = [];
    for (const id of ids) {
      const asset = assets.find((a) => a.id === id);
      if (!asset || asset.type !== AssetType.Image || asset.deletedAt || asset.isOffline)
        throw new BadRequestException(
          'La sélection contient une photo inaccessible, hors ligne, supprimée ou une vidéo.',
        );
      // Crops, rotations (auto-orientation workflow included), straightening and adjustments.
      const edited = asset.isEdited ? await this.assets.getById(id, { edits: true }) : undefined;
      const edits = (edited?.edits ?? []) as AssetEditActionItem[];
      try {
        const m = await sharp(asset.originalPath, { limitInputPixels: INPUT_PIXELS, failOn: 'error' }).metadata();
        if (!m.width || !m.height || (m.pages ?? 1) > 1 || m.format === 'svg' || m.format === 'pdf')
          throw new Error('Unsupported image');
        const rotated = (m.orientation ?? 1) >= 5;
        const originalWidth = rotated ? m.height : m.width,
          originalHeight = rotated ? m.width : m.height;
        const { width, height } = getOutputDimensions(edits, { width: originalWidth, height: originalHeight });
        result.push({
          id,
          name: asset.originalFileName,
          width,
          height,
          originalPath: asset.originalPath,
          edits,
          originalWidth,
          originalHeight,
        });
      } catch {
        throw new BadRequestException(
          `L’original « ${asset.originalFileName} » est illisible ou dépasse 100 mégapixels. Aucun aperçu dégradé ne sera utilisé.`,
        );
      }
    }
    return result;
  }
  /** The photo as displayed: oriented original, then its saved edits when it has any. */
  private async decodeSource(source: CollageInputSource) {
    if (source.edits.length === 0)
      return sharp(source.originalPath, { limitInputPixels: INPUT_PIXELS }).autoOrient().toColourspace('srgb');
    const { data, info } = await this.renderer.renderEdited(source.originalPath, source.edits, INPUT_PIXELS);
    return sharp(data, { raw: rawInput(info) });
  }
  async original(auth: AuthDto, id: string) {
    const [source] = await this.sources(auth, [id]);
    // A bounded working representation, decoded exclusively from the actual original and its edits.
    const decoded = await this.decodeSource(source);
    return decoded.resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  }
  async open(auth: AuthDto, ids: string[]): Promise<CollageCatalog> {
    const sources = await this.sources(auth, ids);
    const focusedSources = await Promise.all(
      sources.map(async (source) => {
        const asset = await this.assets.getById(source.id, { faces: {} });
        const faces = (asset?.faces ?? [])
          .filter((f) => f.imageWidth > 0 && f.imageHeight > 0)
          .map((f) =>
            source.edits.length > 0
              ? transformFaceBoundingBox(f, source.edits, {
                  width: source.originalWidth,
                  height: source.originalHeight,
                })
              : f,
          )
          .filter(
            (f) =>
              f.boundingBoxX2 > Math.max(0, f.boundingBoxX1) &&
              f.boundingBoxY2 > Math.max(0, f.boundingBoxY1) &&
              f.boundingBoxX1 < f.imageWidth &&
              f.boundingBoxY1 < f.imageHeight,
          );
        if (faces.length === 0) return source;
        const x = Math.max(0, Math.min(...faces.map((f) => f.boundingBoxX1 / f.imageWidth)) - 0.04);
        const y = Math.max(0, Math.min(...faces.map((f) => f.boundingBoxY1 / f.imageHeight)) - 0.06);
        const right = Math.min(1, Math.max(...faces.map((f) => f.boundingBoxX2 / f.imageWidth)) + 0.04);
        const bottom = Math.min(1, Math.max(...faces.map((f) => f.boundingBoxY2 / f.imageHeight)) + 0.04);
        return { ...source, focus: { x, y, width: Math.max(0, right - x), height: Math.max(0, bottom - y) } };
      }),
    );
    try {
      await this.seed(auth);
    } catch (error) {
      // Missing built-ins are retried on the next opening; never block the catalog for them
      // (another tab seeding concurrently, or a full collage storage budget).
      if (!(error instanceof ConflictException || error instanceof BadRequestException)) throw error;
    }
    const now = new Date(),
      start = new Date(now.getTime() - 7 * 86_400_000);
    const [themes, usage, ratings] = await Promise.all([
      this.repository.accessible(auth.user.id),
      this.repository.uses(auth.user.id, start, now),
      this.repository.ratings(auth.user.id),
    ]);
    const stats = new Map(usage.map((u) => [u.themeId, u]));
    const items: CollageThemeItem[] = themes.map((t) => ({
      id: t.id,
      ownerId: t.ownerId,
      published: t.published,
      revisionId: t.revisionId,
      definition: t.definition,
      rating: ratings.find((r) => r.themeId === t.id)?.rating ?? 0,
      uses: Number(stats.get(t.id)?.uses ?? 0),
      weeklyUses: t.published ? Number(stats.get(t.id)?.weeklyUses ?? 0) : 0,
      group: 'other',
    }));
    return {
      generatedAt: now.toISOString(),
      periodStart: start.toISOString(),
      sources: focusedSources.map(
        ({ originalPath: _path, edits: _edits, originalWidth: _width, originalHeight: _height, ...source }) => source,
      ),
      themes: rankCollageThemes(items, stats),
    };
  }
  private async seed(auth: AuthDto) {
    const existing = await this.repository.builtinKeys(auth.user.id);
    for (const [key, name, layout, width, height] of [
      ['hero', 'Grand paysage', 'hero', 3600, 2700],
      ['grid', 'Mosaïque', 'grid', 3000, 3000],
      ['columns', 'En colonnes', 'columns', 3600, 2400],
      ['portrait', 'Carte postale', 'grid', 2400, 3600],
      ['blank', 'Thème vierge', 'free', 3000, 3000],
      ...airyCollageLayouts.map(
        (layout, i) =>
          [
            layout,
            [
              'Constellation éditoriale',
              'Couronne signature',
              'Cascade de tirages',
              'Ruban panoramique',
              'Galerie de musée',
              'Éventail léger',
              'Archipel narratif',
              'Angle typographique',
              'Horizons cinéma',
              'Spirale narrative',
            ][i],
            layout,
            3600,
            2700,
          ] as const,
      ),
    ] as const) {
      if (existing.has(key)) continue;
      const definition = { ...newCollageTheme(6, layout), name, width, height };
      definition.frames = layout === 'free' ? [] : collageFrames(6, layout, width, height);
      await this.writeTheme(auth, { definition }, undefined, key);
    }
  }
  private async resource(auth: AuthDto, id: string) {
    this.authenticated(auth);
    const resource = await this.repository.resource(id);
    if (!resource) throw new NotFoundException('Fond introuvable.');
    if (resource.ownerId !== null && resource.ownerId !== auth.user.id) {
      const accessible = await this.repository.accessible(auth.user.id);
      if (accessible.every((t) => t.definition.background.resourceId !== id))
        throw new NotFoundException('Fond introuvable.');
    }
    return resource;
  }
  async resourceBytes(auth: AuthDto, id: string) {
    const r = await this.resource(auth, id);
    return this.storage.readFile(await this.migrateBackground(r));
  }
  async addResource(auth: AuthDto, data: string, name = 'Fond personnel') {
    this.authenticated(auth);
    const bytes = Buffer.from(data.split(',', 2)[1], 'base64');
    if (bytes.length > 8 * 1024 * 1024) throw new BadRequestException('8 Mo maximum pour un arrière-plan.');
    let png: Buffer;
    try {
      const image = sharp(bytes, { limitInputPixels: 32_000_000 });
      const metadata = await image.metadata();
      if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '') || (metadata.pages ?? 1) > 1)
        throw new Error('Raster background required');
      png = await image.autoOrient().toColourspace('srgb').png().toBuffer();
    } catch {
      throw new BadRequestException('Image de fond illisible (32 mégapixels maximum).');
    }
    if (png.length > 8 * 1024 * 1024)
      throw new BadRequestException('Image de fond trop volumineuse après décodage (8 Mo maximum).');
    const id = randomUUID(),
      path = this.resourcePath(auth.user.id, id);
    await this.writeWithinBudget(auth, png.length, 1, async () => {
      this.storage.mkdirSync(dirname(path));
      try {
        await this.storage.createFile(path, png);
        await this.repository.addResource(id, auth.user.id, name);
      } catch (error) {
        await this.storage.unlink(path);
        throw error;
      }
    });
    return { id };
  }
  async writeTheme(auth: AuthDto, input: CollageThemeSaveDto, id?: string, builtin?: string) {
    this.authenticated(auth);
    const definition = CollageThemeSchema.parse(input.definition);
    for (const l of definition.layers)
      if (l.type === 'sticker' && !stickerMap[l.stickerId ?? '']) throw new BadRequestException('Sticker inconnu.');
    if (id) {
      const t = await this.ownTheme(auth, id);
      if (!input.expectedRevision || input.expectedRevision !== t.revisionId)
        throw new ConflictException('Le thème a changé dans un autre onglet. Rechargez-le.');
    }
    if (definition.background.resourceId) {
      const resource = await this.resource(auth, definition.background.resourceId);
      if (resource.ownerId !== null && resource.ownerId !== auth.user.id) {
        const copied = await this.addResource(auth, dataUrl(await this.resourceBytes(auth, resource.id)));
        definition.background.resourceId = copied.id;
      }
      const ownTheme = id ? await this.ownTheme(auth, id) : undefined;
      if (ownTheme?.published) {
        const selected = await this.resource(auth, definition.background.resourceId!);
        if (selected.ownerId !== null) {
          const published = await this.publishBackground(auth, selected.id);
          definition.background.resourceId = published.id;
        }
      }
    }
    const themeId = id ?? randomUUID(),
      revisionId = randomUUID(),
      folder = join(this.folder(auth.user.id, themeId), 'revisions', revisionId);
    const manifest = JSON.stringify(definition),
      checksum = sha(manifest);
    return this.writeWithinBudget(auth, Buffer.byteLength(manifest) + 512 * 1024, 2, async () => {
      let committed = false;
      try {
        this.storage.mkdirSync(folder);
        await this.storage.createFile(join(folder, 'theme.json'), Buffer.from(manifest));
        let background: string | undefined;
        // The background stays in its shared resource file; only the preview embeds it.
        if (definition.background.resourceId)
          background = dataUrl(await this.resourceBytes(auth, definition.background.resourceId));
        const preview = await collageScene({ themeId, revisionId, theme: definition, photos: [] }, [], background, true)
          .resize({ width: 320, height: 320, fit: 'inside' })
          .webp()
          .toBuffer();
        await this.storage.createFile(join(folder, 'preview.webp'), preview);
        const saved = await this.repository.save(
          { id: themeId, ownerId: auth.user.id, revisionId, builtin: builtin ?? null },
          definition,
          checksum,
          input.expectedRevision,
        );
        if (!saved) {
          if (builtin) return;
          throw new ConflictException('Ce thème a été modifié. Rechargez-le avant de sauvegarder.');
        }
        committed = true;
        const savedTheme = await this.theme(auth, themeId);
        return {
          id: themeId,
          ownerId: auth.user.id,
          revisionId,
          published: savedTheme.published,
          definition,
          rating: 0,
          uses: 0,
          weeklyUses: 0,
          group: 'other' as const,
        };
      } finally {
        // Generated UUID paths only; incomplete revisions are never made active.
        if (!committed) await this.storage.unlinkDir(folder, { recursive: true, force: true });
      }
    });
  }
  async preview(auth: AuthDto, id: string) {
    const t = await this.theme(auth, id);
    return this.storage.readFile(join(this.folder(t.ownerId, id), 'revisions', t.revisionId, 'preview.webp'));
  }
  async rate(auth: AuthDto, id: string, rating: number) {
    await this.theme(auth, id);
    await this.repository.rating(auth.user.id, id, rating);
  }
  async publish(auth: AuthDto, id: string, published: boolean) {
    if (!auth.user.isAdmin) throw new ForbiddenException();
    const theme = await this.ownTheme(auth, id);
    if (published && theme.definition.background.resourceId) {
      const background = await this.resource(auth, theme.definition.background.resourceId);
      if (background.ownerId !== null) {
        const shared = await this.publishBackground(auth, background.id);
        await this.writeTheme(
          auth,
          {
            definition: { ...theme.definition, background: { ...theme.definition.background, resourceId: shared.id } },
            expectedRevision: theme.revisionId,
          },
          id,
        );
      }
    }
    await this.repository.publish(id, published);
    const saved = await this.theme(auth, id);
    return {
      id: saved.id,
      ownerId: saved.ownerId,
      revisionId: saved.revisionId,
      published: saved.published,
      definition: saved.definition,
      rating: 0,
      uses: 0,
      weeklyUses: 0,
      group: 'other' as const,
    };
  }
  async remove(auth: AuthDto, id: string) {
    await this.ownTheme(auth, id);
    await this.repository.remove(id);
  }
  async exportTheme(auth: AuthDto, id: string) {
    const t = await this.theme(auth, id);
    const resourceId = t.definition.background.resourceId;
    return {
      version: 1 as const,
      definition: t.definition,
      resources: resourceId ? [{ id: resourceId, data: dataUrl(await this.resourceBytes(auth, resourceId)) }] : [],
    };
  }
  async importTheme(auth: AuthDto, dto: CollageImportDto) {
    const definition = structuredClone(dto.definition),
      resourceId = definition.background.resourceId;
    if (resourceId) {
      const input = dto.resources.find((r) => r.id === resourceId);
      if (!input) throw new BadRequestException('Le fond doit être inclus dans le fichier importé.');
      const imported = await this.addResource(auth, input.data);
      definition.background.resourceId = imported.id;
    }
    return this.writeTheme(auth, { definition });
  }
  private async checkDocument(auth: AuthDto, doc: CollageDocument) {
    CollageDocumentSchema.parse(doc);
    const theme = await this.theme(auth, doc.themeId);
    for (const l of doc.theme.layers)
      if (l.type === 'sticker' && !stickerMap[l.stickerId ?? '']) throw new BadRequestException('Sticker inconnu.');
    if (!(await this.repository.revision(doc.revisionId, doc.themeId)))
      throw new ConflictException('Révision de thème inconnue.');
    if (doc.theme.background.resourceId) await this.resource(auth, doc.theme.background.resourceId);
    const sources = await this.sources(
      auth,
      doc.photos.map((p) => p.assetId),
    );
    return { theme, sources };
  }
  async start(auth: AuthDto, dto: CollageStartDto) {
    const result = await this.repository.locked(`storage:${auth.user.id}`, async () => {
      const { sources } = await this.checkDocument(auth, dto.document);
      if (collageWarnings(dto.document, sources).length > 0 && !dto.acceptedWarnings)
        throw new BadRequestException('Acceptez les avertissements de définition avant de sauvegarder.');
      const fingerprint = sha(JSON.stringify(dto.document));
      await this.repository.createOperation({
        id: dto.id,
        userId: auth.user.id,
        themeId: dto.document.themeId,
        document: dto.document,
        fingerprint,
        status: 'pending',
      });
      const op = await this.repository.operation(dto.id, auth.user.id);
      if (!op || op.fingerprint !== fingerprint)
        throw new ConflictException('Cette opération correspond à un autre collage.');
      return op;
    });
    if (!result) throw new ConflictException('Une écriture de collage est en cours. Réessayez.');
    return this.status(auth, result.id);
  }
  async status(auth: AuthDto, id: string) {
    this.authenticated(auth);
    const op = await this.repository.operation(id, auth.user.id);
    if (!op) throw new NotFoundException();
    return {
      id: op.id,
      status: op.status as import('@immich/sdk').CollageOperation['status'],
      assetId: op.assetId,
      error: op.error,
      progress: op.progress,
    };
  }
  async cancel(auth: AuthDto, id: string) {
    await this.status(auth, id);
    if (!(await this.repository.cancel(id, auth.user.id)))
      throw new ConflictException('L’import a commencé ; terminez ou reprenez cet enregistrement.');
    return this.status(auth, id);
  }
  private async notCancelled(auth: AuthDto, id: string) {
    const status = await this.status(auth, id);
    if (status.status === 'cancelled') throw new ConflictException('Génération annulée.');
  }

  async run(auth: AuthDto, id: string) {
    const existing = await this.status(auth, id);
    if (existing.status === 'complete' || existing.status === 'cancelled') return existing;
    if (this.rendering >= 1) {
      if (existing.status === 'rendering' || existing.status === 'tagging') return existing;
      throw new ConflictException('Un collage est en cours de génération sur ce serveur. Réessayez dans un instant.');
    }
    const result = await this.repository.locked(id, async () => {
      if (this.rendering >= 1) throw new ConflictException('Un collage est déjà en cours de génération. Réessayez.');
      const op = (await this.repository.operation(id, auth.user.id))!;
      if (op.status === 'complete' || op.status === 'cancelled') return this.status(auth, id);
      this.rendering++;
      try {
        const { sources } = await this.checkDocument(auth, op.document),
          doc = op.document;
        const folder = join(StorageCore.getFolderLocation(StorageFolder.CollageThemes, auth.user.id), 'operations', id);
        const output = join(folder, `output.${doc.theme.format === 'jpeg' ? 'jpg' : 'png'}`);
        if (!op.assetId && !(await this.storage.checkFileExists(output))) {
          await this.repository.updateOperation(id, { status: 'rendering', error: null, progress: 5 });
          const blank = { ...doc, theme: { ...doc.theme, frames: [], layers: [] }, photos: [] };
          const background = doc.theme.background.resourceId
            ? dataUrl(await this.resourceBytes(auth, doc.theme.background.resourceId))
            : undefined;
          // Raw RGBA canvas: each layer is composited without re-encoding the whole collage.
          let canvas = await collageScene(blank, [], background)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
          const entries = [
            ...doc.theme.frames.map((f) => ({ z: f.z, frame: f })),
            ...doc.theme.layers.map((l) => ({ z: l.z, layer: l })),
          ].toSorted((a, b) => a.z - b.z);
          for (const [i, entry] of entries.entries()) {
            await this.notCancelled(auth, id);
            const transparent = {
              ...doc,
              theme: {
                ...doc.theme,
                frames: 'frame' in entry ? [entry.frame] : [],
                layers: 'layer' in entry ? [entry.layer] : [],
                background: { color: 'transparent', fit: 'cover' as const },
              },
            };
            const needed: Array<CollageSource & { url: string }> = [];
            if ('frame' in entry) {
              const p = doc.photos.find((p) => p.frameId === entry.frame.id)!,
                source = sources.find((s) => s.id === p.assetId)!;
              // Embed only the pixels the frame displays (zoom included); the SVG keeps the source's
              // logical size, so placement is unchanged and the PNG data URL stays small.
              const t = collageImageTransform(p, entry.frame, doc.theme, source),
                scale = Math.hypot(t.a, t.b);
              const width = Math.max(1, Math.min(source.width, Math.ceil(source.width * scale) + 2)),
                height = Math.max(1, Math.min(source.height, Math.ceil(source.height * scale) + 2));
              const decoded = await this.decodeSource(source);
              const normalized = await decoded
                .resize(width, height, { fit: 'fill' })
                .png({ compressionLevel: 1 })
                .toBuffer();
              needed.push({ ...source, url: dataUrl(normalized) });
            }
            const overlay = await collageScene(transparent, needed)
              .ensureAlpha()
              .raw()
              .toBuffer({ resolveWithObject: true });
            canvas = await sharp(canvas.data, { raw: rawInput(canvas.info) })
              .composite([{ input: overlay.data, raw: rawInput(overlay.info) }])
              .raw()
              .toBuffer({ resolveWithObject: true });
            await this.repository.updateOperation(id, { progress: 5 + Math.round(((i + 1) / entries.length) * 75) });
          }
          await this.notCancelled(auth, id);
          // Use the persisted creation instant, including on a later rendering retry.
          // Explicit UTC offsets prevent a metadata extraction from shifting this date.
          const createdAt = new Date(op.createdAt).toISOString();
          const exifDate = createdAt.slice(0, 19).replaceAll('-', ':').replace('T', ' ');
          const subSecond = createdAt.slice(20, 23);
          const encoder = sharp(canvas.data, { raw: rawInput(canvas.info) })
            .withMetadata({ density: 300 })
            .withExif({
              IFD0: { Software: 'Immich', DateTime: exifDate },
              IFD2: {
                DateTimeOriginal: exifDate,
                DateTimeDigitized: exifDate,
                OffsetTime: '+00:00',
                OffsetTimeOriginal: '+00:00',
                OffsetTimeDigitized: '+00:00',
                SubSecTime: subSecond,
                SubSecTimeOriginal: subSecond,
                SubSecTimeDigitized: subSecond,
              },
            })
            .withXmp(
              `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:collage="https://immich.app/collage/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:exif="http://ns.adobe.com/exif/1.0/" collage:operation="${id}" xmp:CreateDate="${createdAt}" xmp:ModifyDate="${createdAt}" xmp:MetadataDate="${createdAt}" exif:DateTimeOriginal="${createdAt}"/></rdf:RDF></x:xmpmeta>`,
            );
          const bytes =
            doc.theme.format === 'jpeg'
              ? await encoder.jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer()
              : await encoder.png().toBuffer();
          const temporary = `${output}.partial`;
          await this.writeWithinBudget(auth, bytes.length, 1, async () => {
            this.storage.mkdirSync(folder);
            await this.storage.createOrOverwriteFile(temporary, bytes);
            await this.storage.rename(temporary, output);
          });
        }
        await this.notCancelled(auth, id);
        await this.checkDocument(auth, doc);
        if (!(await this.repository.beginImport(id))) throw new ConflictException('Génération annulée.');
        let assetId = op.assetId;
        if (!assetId) {
          const bytes = await this.storage.readFile(output),
            checksum = createHash('sha1').update(bytes).digest();
          assetId = (await this.assets.getUploadAssetIdByChecksum(auth.user.id, checksum)) ?? null;
          if (!assetId) {
            const extension = doc.theme.format === 'jpeg' ? 'jpg' : 'png',
              uploadId = randomUUID(),
              path = StorageCore.getNestedPath(StorageFolder.Upload, auth.user.id, `${uploadId}.${extension}`);
            this.storage.mkdirSync(
              StorageCore.getNestedFolder(StorageFolder.Upload, auth.user.id, `${uploadId}.${extension}`),
            );
            await this.storage.createFile(path, bytes);
            const user = await this.users.get(auth.user.id, {});
            if (!user) throw new ForbiddenException();
            const fresh = {
              ...auth,
              user: {
                ...auth.user,
                quotaUsageInBytes: user.quotaUsageInBytes,
                quotaSizeInBytes: user.quotaSizeInBytes,
              },
            };
            const created = await this.media.uploadAsset(
              fresh,
              {
                fileCreatedAt: new Date(op.createdAt),
                fileModifiedAt: new Date(op.createdAt),
                filename: `Collage-${id}.${extension}`,
              },
              {
                uuid: uploadId,
                checksum,
                originalPath: path,
                originalName: `Collage-${id}.${extension}`,
                size: bytes.length,
              },
            );
            assetId = created.id;
          }
          await this.repository.updateOperation(id, { assetId, progress: 90 });
        }
        const [tag] = await this.tags.upsert(auth, { tags: ['collage'] });
        await this.tags.bulkTagAssets(auth, { assetIds: [assetId], tagIds: [tag.id] });
        const current = await this.checkDocument(auth, doc);
        await this.repository.finalize(op, assetId, current.theme.published);
        await this.storage.unlink(output);
        return this.status(auth, id);
      } catch (error) {
        const current = await this.status(auth, id);
        await this.repository.updateOperation(id, {
          status: current.status === 'tagging' ? 'tagging' : 'failed',
          error: error instanceof Error ? error.message : 'Enregistrement impossible.',
        });
        throw error;
      } finally {
        this.rendering--;
      }
    });
    return result ?? this.status(auth, id);
  }
}
