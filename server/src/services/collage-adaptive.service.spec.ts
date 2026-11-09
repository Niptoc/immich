import {
  adaptCollageDocument,
  adaptCollageTheme,
  collageImageTransform,
  newCollagePhoto,
  collageSvg,
  newCollageTheme,
  type CollageDocument,
  type CollageLayout,
} from '@immich/sdk';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CollageDocumentSchema, CollageThemeSchema } from 'src/dtos/collage.dto.js';
import { collageScene } from 'src/services/collage.service.js';

const sources = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: randomUUID(),
    name: `photo-${i}`,
    width: i % 2 ? 4000 : 6000,
    height: i % 2 ? 6000 : 4000,
  }));

describe('adaptive collage and photo borders', () => {
  it('adapts every layout to 1–10 photos in landscape, portrait and square without losing a source', () => {
    for (const [width, height] of [
      [3600, 2700],
      [2400, 3600],
      [3000, 3000],
    ])
      for (const layout of ['hero', 'grid', 'columns', 'strip'] as CollageLayout[])
        for (let count = 1; count <= 10; count++) {
          const theme = { ...newCollageTheme(6), width, height };
          const selected = sources(count);
          const doc = adaptCollageDocument(
            { themeId: randomUUID(), revisionId: randomUUID(), theme, photos: [] },
            selected,
            layout,
          );
          expect(doc.photos.map((p) => p.assetId)).toEqual(selected.map((s) => s.id));
          expect(doc.theme.frames).toHaveLength(count);
          expect(CollageDocumentSchema.safeParse(doc).success).toBe(true);
        }
  });
  it('retains decorations, photo area, crops, borders and theme identity after a deletion', () => {
    const selected = sources(4),
      theme = newCollageTheme(4);
    theme.frames = theme.frames.map((f) => ({ ...f, y: 0.2 + f.y * 0.6, height: f.height * 0.6 }));
    theme.photoBorder = { color: '#123456', width: 18 };
    theme.frames[1].border = { color: '#ff0000', width: 40 };
    const base: CollageDocument = {
      themeId: randomUUID(),
      revisionId: randomUUID(),
      theme,
      photos: theme.frames.map((f, i) => ({
        ...newCollagePhoto(selected[i], f, theme),
        zoom: 1.5,
        rotation: 20,
        positionX: 0.2,
      })),
    };
    const result = adaptCollageDocument(base, selected.slice(1), 'hero');
    expect(result.themeId).toBe(base.themeId);
    expect(result.revisionId).toBe(base.revisionId);
    expect(result.theme.background).toEqual(theme.background);
    expect(result.theme.layers).toEqual(theme.layers);
    expect(result.photos[0]).toMatchObject({ assetId: selected[1].id, zoom: 1.5, rotation: 20, positionX: 0.2 });
    expect(result.theme.frames[0].border).toEqual({ color: '#ff0000', width: 40 });
    expect(result.theme.frames.every((f) => f.y >= 0.2 && f.y + f.height <= 0.8 + 1e-6)).toBe(true);
    expect(base.theme.frames).toHaveLength(4);
    expect(adaptCollageDocument(base, []).photos).toEqual([]);
    expect(adaptCollageTheme(newCollageTheme(1, 'free'), selected).frames).toEqual([]);
  });
  it('chooses a grid that reduces cropping for all landscape photos and avoids frame/layer ID collisions', () => {
    const selected = sources(4).map((s) => ({ ...s, width: 6000, height: 3000 }));
    const theme = { ...newCollageTheme(6, 'grid'), height: 1800 };
    const result = adaptCollageTheme(theme, selected, 'grid');
    expect(result.frames).toHaveLength(4);
    expect(result.frames.every((f) => (f.width * result.width) / (f.height * result.height) > 1.5)).toBe(true);
    const layer = {
      id: 'frame-0',
      type: 'text' as const,
      x: 0.1,
      y: 0.1,
      width: 0.2,
      height: 0.1,
      rotation: 0,
      z: 30,
      text: 'Titre',
      font: 'DejaVu Sans' as const,
      size: 60,
      color: '#ffffff',
      bold: false,
      italic: false,
      underline: false,
      align: 'left' as const,
    };
    theme.layers = [layer];
    const decorated = adaptCollageTheme(theme, selected);
    expect(decorated.layers).toEqual([layer]);
    expect(CollageThemeSchema.safeParse(decorated).success).toBe(true);
  });
  it('centres known faces when a fill crop has to discard the image sides', () => {
    const theme = newCollageTheme(1),
      frame = theme.frames[0];
    const source = {
      ...sources(1)[0],
      width: 6000,
      height: 2000,
      focus: { x: 0.76, y: 0.3, width: 0.15, height: 0.2 },
    };
    const photo = newCollagePhoto(source, frame, theme);
    const transform = collageImageTransform(photo, frame, theme, source);
    const left = transform.a * source.focus.x * source.width + transform.e;
    const right = transform.a * (source.focus.x + source.focus.width) * source.width + transform.e;
    expect(photo.fit).toBe('cover');
    expect(photo.positionX).toBeGreaterThan(0.5);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(frame.width * theme.width);
  });
  it('draws the border inside the photo and keeps background gaps unchanged in the server render', async () => {
    const theme = {
      ...newCollageTheme(1),
      width: 600,
      height: 600,
      background: { color: '#112233', fit: 'cover' as const },
    };
    theme.frames = [
      {
        id: 'photo',
        x: 0.2,
        y: 0.2,
        width: 0.6,
        height: 0.6,
        rotation: 0,
        z: 0,
        border: { color: '#ff0000', width: 20 },
      },
    ];
    const source = {
      ...sources(1)[0],
      width: 600,
      height: 600,
      url: `data:image/png;base64,${(
        await sharp({ create: { width: 600, height: 600, channels: 3, background: '#ffffff' } })
          .png()
          .toBuffer()
      ).toString('base64')}`,
    };
    const doc = {
      themeId: randomUUID(),
      revisionId: randomUUID(),
      theme,
      photos: [newCollagePhoto(source, theme.frames[0], theme)],
    };
    const { data, info } = await collageScene(doc, [source]).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    expect(pixel(115, 300)).toEqual([17, 34, 51]);
    expect(pixel(125, 300)).toEqual([255, 0, 0]);
    expect(pixel(145, 300)).toEqual([255, 255, 255]);
    expect(collageSvg(doc, [source], undefined, {}, false, 'isolated-')).toContain('clip-isolated-photo');
    const tiled = collageSvg(
      { ...doc, theme: { ...theme, background: { ...theme.background, fit: 'repeat' } } },
      [],
      source.url,
      {},
      true,
      'tile-',
    );
    expect(tiled).toContain('id="tile-background"');
    expect(tiled).toContain('fill="url(#tile-background)"');
    expect(CollageThemeSchema.safeParse(theme).success).toBe(true);
  });
  it('accepts older themes and rejects invalid colors and border widths at both levels', () => {
    const theme = newCollageTheme(1);
    expect(CollageThemeSchema.safeParse(theme).success).toBe(true);
    for (const border of [
      { color: '#ffffff', width: -1 },
      { color: '#ffffff', width: 101 },
      { color: '#ffffff', width: Number.NaN },
      { color: 'url(file:///etc/passwd)', width: 2 },
    ]) {
      expect(CollageThemeSchema.safeParse({ ...theme, photoBorder: border }).success).toBe(false);
      expect(CollageThemeSchema.safeParse({ ...theme, frames: [{ ...theme.frames[0], border }] }).success).toBe(false);
    }
  });
});
