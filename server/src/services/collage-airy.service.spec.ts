import { airyCollageLayouts, adaptCollageDocument, newCollageTheme, collageSvg, type CollageLayout } from '@immich/sdk';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { CollageDocumentSchema } from 'src/dtos/collage.dto.js';

describe('ten new airy collage arrangements', () => {
  it('keeps every source inside the artboard for 1–10 photos and three canvas formats, with intentional empty space', () => {
    for (const layout of airyCollageLayouts)
      for (const [width, height] of [
        [3600, 2700],
        [2400, 3600],
        [3000, 3000],
      ])
        for (let count = 1; count <= 10; count++) {
          const sources = Array.from({ length: count }, (_, i) => ({
            id: randomUUID(),
            name: `p-${i}`,
            width: i % 2 ? 2000 : 6000,
            height: i % 2 ? 6000 : 2000,
          }));
          const theme = { ...newCollageTheme(1), width, height, photoBorder: { width: 20, color: '#123456' } };
          const doc = adaptCollageDocument(
            { themeId: randomUUID(), revisionId: randomUUID(), theme, photos: [] },
            sources,
            layout,
          );
          expect(doc.photos.map((p) => p.assetId)).toEqual(sources.map((s) => s.id));
          expect(CollageDocumentSchema.safeParse(doc).success).toBe(true);
          expect(doc.theme.frames.reduce((area, f) => area + f.width * f.height, 0)).toBeLessThan(0.7);
          expect(doc.theme.frames.every((f) => f.border?.width === 20)).toBe(true);
          const removed = adaptCollageDocument(doc, sources.slice(1), layout);
          expect(removed.photos).toHaveLength(count - 1);
          expect(removed.theme.layout).toBe(layout);
        }
  });
  it('renders the background into the reserved margins and preserves its identity on rearrangement', async () => {
    const theme = newCollageTheme(1);
    theme.background.color = '#123456';
    const sources = Array.from({ length: 4 }, () => ({ id: randomUUID(), name: 'photo', width: 6000, height: 4000 }));
    const doc = adaptCollageDocument(
      { themeId: randomUUID(), revisionId: randomUUID(), theme, photos: [] },
      sources,
      'gallery',
    );
    const { data } = await sharp(Buffer.from(collageSvg(doc, [])))
      .resize(720, 540)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([18, 52, 86]);
    const rearranged = adaptCollageDocument(doc, sources, 'spiral' as CollageLayout);
    expect(rearranged.themeId).toBe(doc.themeId);
    expect(rearranged.theme.background).toEqual(doc.theme.background);
  });
});
