import {
  type CollageDocument,
  type CollageThemeItem,
  boundCollageFrame,
  collageFrames,
  collageImageTransform,
  collageSvg,
  collageWarnings,
  newCollageTheme,
} from '@immich/sdk';
import { randomFillSync, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CollageDocumentSchema, CollageStartDto, CollageThemeSchema } from 'src/dtos/collage.dto.js';
import { collageScene, rankCollageThemes } from 'src/services/collage.service.js';

const document = (): CollageDocument => {
  const theme = newCollageTheme(1);
  return {
    themeId: randomUUID(),
    revisionId: randomUUID(),
    theme,
    photos: [
      { frameId: theme.frames[0].id, assetId: randomUUID(), zoom: 1, rotation: 0, positionX: 0.5, positionY: 0.5 },
    ],
  };
};
describe('photo collage geometry and validation', () => {
  it('accepts saving without the removed crop confirmation, including older clients', () => {
    const value = { id: randomUUID(), document: document(), acceptedWarnings: true };
    expect(CollageStartDto.schema.safeParse(value).success).toBe(true);
    expect(CollageStartDto.schema.safeParse({ ...value, checkedCrops: false }).success).toBe(true);
  });
  it('shows every source corner without clipping, including rotated photos and off-centre positions', () => {
    const doc = document(),
      frame = doc.theme.frames[0],
      photo = doc.photos[0];
    photo.fit = 'contain';
    for (const source of [
      { width: 4000, height: 2000 },
      { width: 2000, height: 4000 },
    ])
      for (const rotation of [0, 30, 90, -120])
        for (const position of [0, 0.5, 1]) {
          Object.assign(photo, { rotation, positionX: position, positionY: position });
          const m = collageImageTransform(photo, frame, doc.theme, source);
          for (const [x, y] of [
            [0, 0],
            [source.width, 0],
            [0, source.height],
            [source.width, source.height],
          ]) {
            const px = m.a * x + m.c * y + m.e,
              py = m.b * x + m.d * y + m.f;
            expect(px).toBeGreaterThanOrEqual(-1e-6);
            expect(py).toBeGreaterThanOrEqual(-1e-6);
            expect(px).toBeLessThanOrEqual(frame.width * doc.theme.width + 1e-6);
            expect(py).toBeLessThanOrEqual(frame.height * doc.theme.height + 1e-6);
          }
        }
    const legacy = { ...photo, fit: undefined };
    expect(collageImageTransform({ ...legacy, fit: 'cover' }, frame, doc.theme, { width: 4000, height: 3000 })).toEqual(
      collageImageTransform(legacy, frame, doc.theme, { width: 4000, height: 3000 }),
    );
  });
  it('renders an original whose PNG data URL exceeds the XML attribute limit', async () => {
    const doc = document();
    doc.theme.width = doc.theme.height = 600;
    doc.photos[0].fit = 'contain';
    const width = 2100,
      height = 1600;
    const png = await sharp(randomFillSync(Buffer.alloc(width * height * 3)), { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer();
    const sources = [
      {
        id: doc.photos[0].assetId,
        name: 'large original',
        width,
        height,
        url: `data:image/png;base64,${png.toString('base64')}`,
      },
    ];
    expect(sources[0].url.length).toBeGreaterThan(10_000_000);
    await expect(sharp(Buffer.from(collageSvg(doc, sources))).toBuffer()).rejects.toThrow(/XML|corrupt|huge/i);
    const output = await collageScene(doc, sources).png().toBuffer();
    expect(await sharp(output).metadata()).toMatchObject({ width: 600, height: 600, format: 'png' });
    expect(() => collageScene({ ...doc, theme: { ...doc.theme, width: 8000, height: 8000 } }, sources)).toThrow(
      '32 mégapixels',
    );
    expect(() => collageScene(doc, [{ ...sources[0], url: 'file:///etc/passwd' }])).toThrow('PNG');
  });
  it('keeps exactly 10 mm outside and 3 mm between frames at 300 dpi', () => {
    const frames = collageFrames(4, 'grid', 3600, 2700);
    expect(((frames[0].x * 3600) / 300) * 25.4).toBeCloseTo(10);
    expect(((frames[0].y * 2700) / 300) * 25.4).toBeCloseTo(10);
    expect((((frames[1].x - frames[0].x - frames[0].width) * 3600) / 300) * 25.4).toBeCloseTo(3);
    expect((((1 - frames[3].y - frames[3].height) * 2700) / 300) * 25.4).toBeCloseTo(10);
  });
  it('never loses a source for 1..10 photos and varied formats', () => {
    for (const n of Array.from({ length: 10 }, (_, i) => i + 1))
      for (const [width, height] of [
        [3600, 2700],
        [2700, 3600],
        [3000, 3000],
      ])
        for (const layout of ['grid', 'hero', 'columns'] as const) {
          const theme = {
            ...newCollageTheme(n, layout),
            width,
            height,
            frames: collageFrames(n, layout, width, height),
          };
          expect(theme.frames).toHaveLength(n);
          expect(CollageThemeSchema.safeParse(theme).success).toBe(true);
        }
  });
  it('rejects injected paths, remote backgrounds, NaN, oversized output and duplicate source assignments', () => {
    const doc = document();
    expect(CollageDocumentSchema.safeParse(doc).success).toBe(true);
    expect(
      CollageThemeSchema.safeParse({
        ...doc.theme,
        background: { ...doc.theme.background, url: 'http://localhost/internal' },
      }).success,
    ).toBe(false);
    expect(CollageThemeSchema.safeParse({ ...doc.theme, width: 8000, height: 8000 }).success).toBe(false);
    expect(
      CollageThemeSchema.safeParse({
        ...doc.theme,
        frames: [{ ...doc.theme.frames[0], id: '../private', x: NaN }],
      }).success,
    ).toBe(false);
    expect(CollageDocumentSchema.safeParse({ ...doc, photos: [...doc.photos, doc.photos[0]] }).success).toBe(false);
  });
  it('keeps rotated frames inside output and separates frame rotation from photo crop', () => {
    const doc = document(),
      photo = doc.photos[0],
      frame = doc.theme.frames[0];
    for (const rotation of [0, 30, 90, -120]) {
      const bound = boundCollageFrame({ ...frame, rotation, x: -0.3, y: 0.9 }, doc.theme);
      expect(CollageThemeSchema.safeParse({ ...doc.theme, frames: [bound] }).success).toBe(true);
      expect(collageImageTransform(photo, { ...frame, rotation }, doc.theme, { width: 4000, height: 3000 })).toEqual(
        collageImageTransform(photo, frame, doc.theme, { width: 4000, height: 3000 }),
      );
    }
  });
  it('warns according to effective zoom and resolution', () => {
    const doc = document(),
      sources = [{ id: doc.photos[0].assetId, name: 'original.jpg', width: 6000, height: 4000 }];
    expect(collageWarnings(doc, sources)).toEqual([]);
    doc.photos[0].zoom = 8;
    expect(collageWarnings(doc, sources)[0]).toContain('original.jpg');
  });
  it('renders real pixels from the shared scene and escapes hostile text', async () => {
    const doc = document();
    doc.theme.width = 600;
    doc.theme.height = 600;
    doc.theme.frames = [{ id: 'a', x: 0, y: 0, width: 1, height: 1, rotation: 0, z: 0 }];
    doc.photos[0].frameId = 'a';
    const original = await sharp({ create: { width: 1200, height: 1200, channels: 3, background: '#ff0000' } })
      .png()
      .toBuffer();
    const svg = collageSvg(doc, [
      {
        id: doc.photos[0].assetId,
        name: 'original',
        width: 1200,
        height: 1200,
        url: `data:image/png;base64,${original.toString('base64')}`,
      },
    ]);
    const { data, info } = await sharp(Buffer.from(svg)).raw().toBuffer({ resolveWithObject: true });
    expect(info.width).toBe(600);
    expect(data[0]).toBe(255);
    expect(data[1]).toBe(0);
    doc.theme.layers.push({
      id: 'hostile-text',
      type: 'text',
      text: '<script>alert(1)</script> & "photo"',
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      rotation: 0,
      z: 5,
      font: 'DejaVu Sans',
      size: 24,
      color: '#000000',
      bold: false,
      italic: false,
      underline: false,
      align: 'left',
    });
    const escaped = collageSvg(doc, []);
    expect(escaped).not.toContain('<script>');
    expect(escaped).toContain('&lt;script&gt;');
    expect(escaped).toContain('&amp;');
  });
});
const item = (id: string, uses: number, weeklyUses: number, published = true): CollageThemeItem => ({
  id,
  ownerId: 'owner',
  revisionId: 'revision',
  definition: { ...newCollageTheme(1), name: id },
  uses,
  weeklyUses,
  published,
  rating: 5,
  group: 'other',
});
describe('theme ranking', () => {
  it('puts three personal then three other public weekly favourites without duplicates', () => {
    const themes = [
      item('a', 9, 20),
      item('b', 8, 19),
      item('c', 7, 18, false),
      item('d', 0, 17),
      item('e', 0, 16),
      item('f', 0, 15),
      item('private', 0, 999, false),
      item('unused', 0, 0),
    ];
    const ranked = rankCollageThemes(themes, new Map());
    expect(ranked.slice(0, 6).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(new Set(ranked.map((x) => x.id)).size).toBe(themes.length);
    expect(ranked.find((x) => x.id === 'private')?.group).toBe('other');
  });
  it('does not invent uses to fill empty groups and resolves ties stably', () => {
    const ranked = rankCollageThemes([item('b', 0, 0), item('a', 0, 0)], new Map());
    expect(ranked.map((x) => x.id)).toEqual(['a', 'b']);
    expect(ranked.every((x) => x.group === 'other')).toBe(true);
    expect(rankCollageThemes([item('b', 1, 1), item('a', 1, 1)], new Map()).map((x) => x.id)).toEqual(['a', 'b']);
  });
});
