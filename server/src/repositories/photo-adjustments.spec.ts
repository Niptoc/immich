import { applyPhotoAdjustments, defaultPhotoAdjustments } from '@immich/sdk';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { AssetEditAction, MirrorAxis } from 'src/dtos/editing.dto.js';
import { Colorspace, ImageFormat } from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { automock } from 'test/utils.js';

const repository = () =>
  new MediaRepository(automock(LoggingRepository, { args: [undefined, { getEnv: () => ({}) }], strict: false }));

describe('saved photo adjustment pixels', () => {
  it('matches the shared preview kernel for copies and saved thumbnails, including alpha', async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'photo-adjust-'));
    const input = join(directory.path, 'source.png'),
      copy = join(directory.path, 'copy.png'),
      thumbnail = join(directory.path, 'thumb.png');
    const pixels = Buffer.from(
      Array.from({ length: 24 * 32 }, (_, i) => [60 + (i % 120), 80, 110, i % 2 ? 127 : 255]).flat(),
    );
    await sharp(pixels, { raw: { width: 32, height: 24, channels: 4 } })
      .png()
      .toFile(input);
    const settings = {
      ...defaultPhotoAdjustments(),
      brightness: 12,
      contrast: 10,
      temperature: 15,
      saturation: -25,
      filter: 'warm' as const,
      intensity: 45,
    };
    const edits = [{ action: AssetEditAction.Adjust, parameters: settings }] as const;
    const sut = repository();
    await sut.renderEditedCopy(input, [...edits], copy);
    const decoded = await sut.decodeImage(input, { colorspace: Colorspace.Srgb, processInvalidImages: false });
    await sut.generateThumbnail(
      decoded,
      {
        edits: [...edits],
        colorspace: Colorspace.Srgb,
        processInvalidImages: false,
        decodingTier: 0,
        format: ImageFormat.Webp,
        quality: 100,
      },
      thumbnail,
    );
    const expected = Buffer.from(pixels);
    applyPhotoAdjustments(expected, settings);
    // Compare like-for-like encodings: WebP's chroma subsampling is deliberately lossy.
    const expectedWebp = await sharp(expected, { raw: { width: 32, height: 24, channels: 4 } })
      .withIccProfile('srgb')
      .webp({ quality: 100 })
      .toBuffer();
    const referenceWebp = await sharp(expectedWebp).ensureAlpha().raw().toBuffer();
    for (const [file, reference] of [
      [copy, expected],
      [thumbnail, referenceWebp],
    ] as const) {
      const actual = await sharp(file).ensureAlpha().raw().toBuffer();
      expect(actual.length).toBe(reference.length);
      for (let i = 0; i < actual.length; i++) expect(Math.abs(actual[i] - reference[i])).toBeLessThanOrEqual(1);
    }
  });

  it('combines adjustments with fine rotation, crop and quarter turns without empty edges or source changes', async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'photo-adjust-'));
    const input = join(directory.path, 'source.png'),
      output = join(directory.path, 'copy.png');
    await sharp({ create: { width: 240, height: 160, channels: 4, background: '#777777' } })
      .png()
      .toFile(input);
    const sut = repository();
    const settings = { ...defaultPhotoAdjustments(), brightness: 20 };
    const dimensions = await sut.renderEditedCopy(
      input,
      [
        { action: AssetEditAction.Crop, parameters: { x: 20, y: 20, width: 100, height: 80 } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
        { action: AssetEditAction.Straighten, parameters: { angle: 12.3 } },
        { action: AssetEditAction.Adjust, parameters: settings },
      ],
      output,
    );
    expect(dimensions).toEqual({ width: 80, height: 100 });
    const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(4);
    expect(data[0]).toBeGreaterThan(119);
    for (let i = 3; i < data.length; i += 4) expect(data[i]).toBe(255);
    const metadata = await sharp(input).metadata();
    expect(metadata.width).toBe(240);
  });
  it('keeps the exact selected pixels when a crop is mirrored and rotated with adjustments', async () => {
    using directory = mkdtempDisposableSync(join(tmpdir(), 'photo-adjust-'));
    const input = join(directory.path, 'source.png');
    const output = join(directory.path, 'copy.png');
    const levels = [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160];
    const raw = { width: 4, height: 3, channels: 3 as const };
    await sharp(Buffer.from(levels.flatMap((value) => [value, value, value])), { raw })
      .png()
      .toFile(input);
    const sut = repository();
    await sut.renderEditedCopy(
      input,
      [
        { action: AssetEditAction.Crop, parameters: { x: 1, y: 1, width: 3, height: 2 } },
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
        { action: AssetEditAction.Adjust, parameters: { ...defaultPhotoAdjustments(), brightness: 10 } },
      ],
      output,
    );
    const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([2, 3]);
    const expected = [166, 126, 156, 116, 146, 106];
    for (let i = 0; i < expected.length; i++) expect(Math.abs(data[i * 4] - expected[i])).toBeLessThanOrEqual(1);
  });
});
