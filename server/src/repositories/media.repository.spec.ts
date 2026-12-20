import type { Pixels } from '@immich/native-core';
import { ExifDateTime, exiftool } from 'exiftool-vendored';
import ffmpeg, { FfprobeData } from 'fluent-ffmpeg';
import { mkdtempDisposableSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { AssetEditAction, AssetEditActionItem, MirrorAxis } from 'src/dtos/editing.dto.js';
import { Colorspace, ImageEffort, ImageFormat } from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import { MediaRepository } from 'src/repositories/media.repository.js';
import { automock } from 'test/utils.js';

const getPixelColor = ({ data, width }: Pixels, x: number, y: number) => {
  const idx = (y * width + x) * 4;
  return {
    r: data[idx],
    g: data[idx + 1],
    b: data[idx + 2],
  };
};

type Color = [number, number, number];

const buildTestImage = (width: number, height: number, color: (x: number, y: number) => Color) => {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels.set(color(x, y), (y * width + x) * 3);
    }
  }
  return Buffer.concat([Buffer.from(`P6 ${width} ${height} 255\n`), pixels]);
};

// a 4 quadrant image for testing mirroring: red, green, blue and yellow
const buildTestQuadImage = () =>
  buildTestImage(1000, 1000, (x, y) =>
    y < 500 ? (x < 500 ? [255, 0, 0] : [0, 255, 0]) : x < 500 ? [0, 0, 255] : [255, 255, 0],
  );

describe(MediaRepository.name, () => {
  let sut: MediaRepository;

  beforeEach(() => {
    // eslint-disable-next-line no-sparse-arrays
    sut = new MediaRepository(automock(LoggingRepository, { args: [, { getEnv: () => ({}) }], strict: false }));
  });

  const applyEdits = async (input: Buffer, edits: AssetEditActionItem[]) => {
    using decoded = await sut.decodeImage(input, { profile: Colorspace.Srgb, strict: true });
    return decoded.pixels(sut['transform']({ edits }));
  };

  describe('edit (single actions)', () => {
    it('should apply crop edit correctly', async () => {
      const result = await applyEdits(
        buildTestImage(1000, 900, () => [255, 0, 0]),
        [
          {
            action: AssetEditAction.Crop,
            parameters: {
              x: 100,
              y: 200,
              width: 700,
              height: 300,
            },
          },
        ],
      );
      expect(result.width).toBe(700);
      expect(result.height).toBe(300);
    });
    it('should apply rotate edit correctly', async () => {
      const result = await applyEdits(
        buildTestImage(500, 1000, () => [255, 0, 0]),
        [
          {
            action: AssetEditAction.Rotate,
            parameters: {
              angle: 90,
            },
          },
        ],
      );
      expect(result.width).toBe(1000);
      expect(result.height).toBe(500);
    });

    it('should apply mirror edit correctly', async () => {
      const resultHorizontal = await applyEdits(buildTestQuadImage(), [
        {
          action: AssetEditAction.Mirror,
          parameters: {
            axis: MirrorAxis.Horizontal,
          },
        },
      ]);
      expect(resultHorizontal.width).toBe(1000);
      expect(resultHorizontal.height).toBe(1000);

      expect(getPixelColor(resultHorizontal, 10, 10)).toEqual({ r: 0, g: 255, b: 0 });
      expect(getPixelColor(resultHorizontal, 990, 10)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(resultHorizontal, 10, 990)).toEqual({ r: 255, g: 255, b: 0 });
      expect(getPixelColor(resultHorizontal, 990, 990)).toEqual({ r: 0, g: 0, b: 255 });

      const resultVertical = await applyEdits(buildTestQuadImage(), [
        {
          action: AssetEditAction.Mirror,
          parameters: {
            axis: MirrorAxis.Vertical,
          },
        },
      ]);
      expect(resultVertical.width).toBe(1000);
      expect(resultVertical.height).toBe(1000);

      // top-left should now be bottom-left (blue)
      expect(getPixelColor(resultVertical, 10, 10)).toEqual({ r: 0, g: 0, b: 255 });
      // top-right should now be bottom-right (yellow)
      expect(getPixelColor(resultVertical, 990, 10)).toEqual({ r: 255, g: 255, b: 0 });
      // bottom-left should now be top-left (red)
      expect(getPixelColor(resultVertical, 10, 990)).toEqual({ r: 255, g: 0, b: 0 });
      // bottom-right should now be top-right (blue)
      expect(getPixelColor(resultVertical, 990, 990)).toEqual({ r: 0, g: 255, b: 0 });
    });
  });

  describe('edit (multiple sequential edits)', () => {
    it('should apply horizontal mirror then vertical mirror (equivalent to 180° rotation)', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Vertical } },
      ]);
      expect(result.width).toBe(1000);
      expect(result.height).toBe(1000);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 255, g: 255, b: 0 });
      expect(getPixelColor(result, 990, 10)).toEqual({ r: 0, g: 0, b: 255 });
      expect(getPixelColor(result, 10, 990)).toEqual({ r: 0, g: 255, b: 0 });
      expect(getPixelColor(result, 990, 990)).toEqual({ r: 255, g: 0, b: 0 });
    });

    it('should apply rotate 90° then horizontal mirror', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
      ]);
      expect(result.width).toBe(1000);
      expect(result.height).toBe(1000);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 990, 10)).toEqual({ r: 0, g: 0, b: 255 });
      expect(getPixelColor(result, 10, 990)).toEqual({ r: 0, g: 255, b: 0 });
      expect(getPixelColor(result, 990, 990)).toEqual({ r: 255, g: 255, b: 0 });
    });

    it('should apply 180° rotation', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [{ action: AssetEditAction.Rotate, parameters: { angle: 180 } }]);
      expect(result.width).toBe(1000);
      expect(result.height).toBe(1000);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 255, g: 255, b: 0 });
      expect(getPixelColor(result, 990, 10)).toEqual({ r: 0, g: 0, b: 255 });
      expect(getPixelColor(result, 10, 990)).toEqual({ r: 0, g: 255, b: 0 });
      expect(getPixelColor(result, 990, 990)).toEqual({ r: 255, g: 0, b: 0 });
    });

    it('should apply 270° rotations', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [{ action: AssetEditAction.Rotate, parameters: { angle: 270 } }]);
      expect(result.width).toBe(1000);
      expect(result.height).toBe(1000);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 0, g: 255, b: 0 });
      expect(getPixelColor(result, 990, 10)).toEqual({ r: 255, g: 255, b: 0 });
      expect(getPixelColor(result, 10, 990)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 990, 990)).toEqual({ r: 0, g: 0, b: 255 });
    });

    it('should apply crop then rotate 90°', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [
        { action: AssetEditAction.Crop, parameters: { x: 0, y: 0, width: 1000, height: 500 } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
      ]);
      expect(result.width).toBe(500);
      expect(result.height).toBe(1000);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 10, 990)).toEqual({ r: 0, g: 255, b: 0 });
    });

    it('should apply rotate 90° then crop', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [
        { action: AssetEditAction.Crop, parameters: { x: 0, y: 0, width: 500, height: 1000 } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
      ]);
      expect(result.width).toBe(1000);
      expect(result.height).toBe(500);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 0, g: 0, b: 255 });
      expect(getPixelColor(result, 990, 10)).toEqual({ r: 255, g: 0, b: 0 });
    });

    it('should apply vertical mirror then horizontal mirror then rotate 90°', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Vertical } },
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
      ]);
      expect(result.width).toBe(1000);
      expect(result.height).toBe(1000);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 0, g: 255, b: 0 });
      expect(getPixelColor(result, 990, 10)).toEqual({ r: 255, g: 255, b: 0 });
      expect(getPixelColor(result, 10, 990)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 990, 990)).toEqual({ r: 0, g: 0, b: 255 });
    });

    it('should apply crop to single quadrant then mirror', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [
        { action: AssetEditAction.Crop, parameters: { x: 0, y: 0, width: 500, height: 500 } },
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
      ]);
      expect(result.width).toBe(500);
      expect(result.height).toBe(500);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 490, 10)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 10, 490)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 490, 490)).toEqual({ r: 255, g: 0, b: 0 });
    });

    it('should apply all operations: crop, rotate, mirror', async () => {
      const imageBuffer = buildTestQuadImage();
      const result = await applyEdits(imageBuffer, [
        { action: AssetEditAction.Crop, parameters: { x: 0, y: 0, width: 500, height: 1000 } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
        { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
      ]);
      expect(result.width).toBe(1000);
      expect(result.height).toBe(500);

      expect(getPixelColor(result, 10, 10)).toEqual({ r: 255, g: 0, b: 0 });
      expect(getPixelColor(result, 990, 10)).toEqual({ r: 0, g: 0, b: 255 });
    });
  });

  describe('probe', () => {
    it.each([
      { formatLongName: 'QuickTime / MOV', nbFrames: 'N/A', isFragmented: true },
      { formatLongName: 'QuickTime / MOV', nbFrames: '557', isFragmented: false },
      { formatLongName: 'Matroska / WebM', nbFrames: 'N/A', isFragmented: false },
    ])('should detect fragmentation for $formatLongName with $nbFrames frames', async (testCase) => {
      const data = {
        format: { format_name: 'test', format_long_name: testCase.formatLongName },
        streams: [{ index: 0, codec_type: 'video', codec_name: 'h264', nb_frames: testCase.nbFrames }],
      } as FfprobeData;
      vi.spyOn(ffmpeg, 'ffprobe').mockImplementation((...args: unknown[]) =>
        (args.at(-1) as (error: null, data: FfprobeData) => void)(null, data),
      );

      const { format } = await sut.probe('/path/to/video');

      expect(format.isFragmented).toBe(testCase.isFragmented);
    });

    it('should keep the numerator and denominator of the video time base', async () => {
      const data = {
        format: { format_name: 'avi', format_long_name: 'AVI (Audio Video Interleaved)' },
        streams: [{ index: 0, codec_type: 'video', codec_name: 'mjpeg', time_base: '33333/1000000' }],
      } as FfprobeData;
      vi.spyOn(ffmpeg, 'ffprobe').mockImplementation((...args: unknown[]) =>
        (args.at(-1) as (error: null, data: FfprobeData) => void)(null, data),
      );

      const { videoStreams } = await sut.probe('/path/to/video');

      expect(videoStreams[0]).toMatchObject({ timeBase: 1_000_000, timeBaseNum: 33_333 });
    });
  });

  describe('generateThumbnail', () => {
    it('preserves EXIF, IPTC and XMP, normalizes orientation and gives each copy a distinct identity', async () => {
      const dir = mkdtempDisposableSync(join(tmpdir(), 'photo-editor-metadata-'));
      const source = join(dir.path, 'source.jpg');
      const output = join(dir.path, 'result.jpg');
      await sharp({ create: { width: 240, height: 160, channels: 3, background: '#ffffff' } })
        .jpeg()
        .toFile(source);
      await exiftool.write(
        source,
        {
          Make: 'Test camera',
          GPSLatitude: 48.8,
          GPSLongitude: 2.3,
          DateTimeOriginal: '2020:07:14 12:30:00',
          OffsetTimeOriginal: '+02:00',
          Copyright: 'Photographer',
          Keywords: ['vacances'],
          Title: 'Summer',
          'Orientation#': 6,
        },
        { writeArgs: ['-overwrite_original'] },
      );
      const original = await readFile(source);
      const dimensions = await sut.renderEditedCopy(
        source,
        [{ action: AssetEditAction.Straighten, parameters: { angle: 12.3 } }],
        output,
      );
      await sut.copyPhotoMetadata(source, output);
      await sut.writeExif(
        {
          orientation: '1',
          exifImageWidth: dimensions.width,
          exifImageHeight: dimensions.height,
          dateTimeOriginal: new Date('2020-07-14T10:30:00Z'),
          timeZone: 'Europe/Paris',
        },
        output,
      );
      await sut.identifyEditedCopy(output, 'first-copy', 'My caption');
      const tags = await exiftool.read(output);
      expect(tags.Make).toBe('Test camera');
      expect(tags.GPSLatitude).toBeCloseTo(48.8);
      expect(tags.GPSLongitude).toBeCloseTo(2.3);
      expect(String(tags.DateTimeOriginal)).toContain('2020');
      expect((tags.DateTimeOriginal as ExifDateTime).toDate().toISOString()).toBe('2020-07-14T10:30:00.000Z');
      expect(tags.Copyright).toBe('Photographer');
      expect(tags.Title).toBe('Summer');
      expect(tags.Keywords).toContain('vacances');
      expect(tags.Orientation).toBe(1);
      expect(tags.ExifImageWidth).toBe(160);
      expect(tags.ExifImageHeight).toBe(240);
      expect(tags.ImageDescription).toBe('My caption');
      const firstCopy = await readFile(output);
      await sut.identifyEditedCopy(output, 'second-copy', 'My caption');
      expect(await readFile(output)).not.toEqual(firstCopy);
      expect(await readFile(source)).toEqual(original);
      await sut.writeExif({ dateTimeOriginal: new Date('2020-11-14T11:30:00Z'), timeZone: 'Europe/Paris' }, output);
      const winterTags = await exiftool.read(output);
      expect((winterTags.DateTimeOriginal as ExifDateTime).toDate().toISOString()).toBe('2020-11-14T11:30:00.000Z');
    });

    it.each([-45, -12.3, 0.1, 23.7, 45])('renders %s degree straightening without empty edge pixels', async (angle) => {
      const dir = mkdtempDisposableSync(join(tmpdir(), 'photo-editor-'));
      const source = join(dir.path, 'source.png');
      const output = join(dir.path, 'result.png');
      await sharp({ create: { width: 240, height: 160, channels: 4, background: '#ffffff' } })
        .png()
        .toFile(source);
      await sut.renderEditedCopy(source, [{ action: AssetEditAction.Straighten, parameters: { angle } }], output);
      const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      expect(info.width).toBe(240);
      expect(info.height).toBe(160);
      expect(data.reduce((minimum, value) => Math.min(minimum, value), 255)).toBeGreaterThanOrEqual(250);
    });

    it('combines straightening, crop, flip and quarter turns with the expected output size', async () => {
      const dir = mkdtempDisposableSync(join(tmpdir(), 'photo-editor-'));
      const source = join(dir.path, 'source.png');
      const output = join(dir.path, 'result.png');
      await sharp({ create: { width: 240, height: 160, channels: 3, background: '#ffffff' } })
        .png()
        .toFile(source);
      const dimensions = await sut.renderEditedCopy(
        source,
        [
          { action: AssetEditAction.Crop, parameters: { x: 20, y: 10, width: 100, height: 80 } },
          { action: AssetEditAction.Mirror, parameters: { axis: MirrorAxis.Horizontal } },
          { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
          { action: AssetEditAction.Straighten, parameters: { angle: -12.3 } },
        ],
        output,
      );
      expect(dimensions).toEqual({ width: 80, height: 100 });
    });

    it('renders straightening and adjustments from a native bitmap into the requested size', async () => {
      const dir = mkdtempDisposableSync(join(tmpdir(), 'media-repository-'));
      const file = join(dir.path, 'edited.jpeg');
      using decoded = await sut.decodeImage(
        buildTestImage(400, 300, () => [128, 128, 128]),
        { profile: Colorspace.Srgb, strict: true },
      );
      const edits: AssetEditActionItem[] = [
        { action: AssetEditAction.Crop, parameters: { x: 50, y: 30, width: 300, height: 200 } },
        { action: AssetEditAction.Rotate, parameters: { angle: 90 } },
        { action: AssetEditAction.Straighten, parameters: { angle: 7.5 } },
        {
          action: AssetEditAction.Adjust,
          parameters: {
            version: 1,
            brightness: 60,
            contrast: 0,
            highlights: 0,
            shadows: 0,
            whitePoint: 0,
            blackPoint: 0,
            saturation: 0,
            temperature: 0,
            tint: 0,
            filter: 'original',
            intensity: 100,
          },
        },
      ];

      await sut.generateThumbnail(
        decoded,
        {
          edits,
          size: 100,
          quality: 90,
          format: ImageFormat.Jpeg,
          effort: ImageEffort.Medium,
          progressive: false,
          decodingTier: 0,
        },
        file,
      );
      const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
      // Rotated 90°, then the shorter side is reduced to the requested size.
      expect([info.width, info.height]).toEqual([100, 150]);
      const minimum = data.reduce((value, channel) => Math.min(value, channel), 255);
      // Brighter than the grey source, without black borders from the fine rotation.
      expect(minimum).toBeGreaterThan(140);

      const thumbhash = await sut.generateThumbhash(decoded, { edits });
      expect(thumbhash.length).toBeGreaterThan(0);
    });

    it('keeps the native pipeline for neutral adjustments', async () => {
      using decoded = await sut.decodeImage(buildTestQuadImage(), { profile: Colorspace.Srgb, strict: true });
      const pixels = vi.spyOn(decoded, 'pixels');
      await sut.generateThumbhash(decoded, {
        edits: [{ action: AssetEditAction.Straighten, parameters: { angle: 0 } }],
      });
      expect(pixels).toHaveBeenCalledWith(expect.objectContaining({ size: 100, fit: 'inside' }));
    });

    it('should process random Authentik thumbnail image', async () => {
      const response = await fetch(
        'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2NHB4IiBoZWlnaHQ9IjY0cHgiIHZpZXdCb3g9IjAgMCA2NCA2NCIgdmVyc2lvbj0iMS4xIj48cmVjdCBmaWxsPSIjMzc3YjM3IiBjeD0iMzIiIGN5PSIzMiIgd2lkdGg9IjY0IiBoZWlnaHQ9IjY0IiByPSIzMiIvPjx0ZXh0IHg9IjUwJSIgeT0iNTAlIiBzdHlsZT0iY29sb3I6ICNmZmY7IGxpbmUtaGVpZ2h0OiAxOyBmb250LWZhbWlseTogJ1JlZEhhdFRleHQnLCdPdmVycGFzcycsb3ZlcnBhc3MsaGVsdmV0aWNhLGFyaWFsLHNhbnMtc2VyaWY7ICIgZmlsbD0iI2ZmZiIgYWxpZ25tZW50LWJhc2VsaW5lPSJtaWRkbGUiIGRvbWluYW50LWJhc2VsaW5lPSJtaWRkbGUiIHRleHQtYW5jaG9yPSJtaWRkbGUiIGZvbnQtc2l6ZT0iMjgiIGZvbnQtd2VpZ2h0PSI0MDAiIGR5PSIuMWVtIj5BQTwvdGV4dD48L3N2Zz4=',
      );
      const buffer = Buffer.from(await response.arrayBuffer());
      const dir = mkdtempDisposableSync(join(tmpdir(), 'media-repository-'));
      const file = join(dir.path, 'test.webp');
      using decoded = await sut.decodeImage(buffer, { profile: Colorspace.P3, strict: true });
      await sut.generateThumbnail(
        decoded,
        {
          quality: 80,
          format: ImageFormat.Webp,
          effort: ImageEffort.Medium,
          progressive: false,
          decodingTier: 0,
        },
        file,
      );

      expect(statSync(file).blksize).toBeGreaterThan(0);
    });
  });
});
