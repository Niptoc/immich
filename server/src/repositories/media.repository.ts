import { decodeImage, imageDimensions, type Decode, type Encode, type Step, type Transform } from '@immich/native-core';
import {
  applyPhotoAdjustments,
  isNeutralPhotoAdjustments,
  straightenGeometry,
  type PhotoAdjustments,
} from '@immich/sdk';
import { Injectable } from '@nestjs/common';
import { ExifDateTime, WriteTags, exiftool } from 'exiftool-vendored';
import ffmpeg, { FfprobeData, FfprobeStream } from 'fluent-ffmpeg';
import { camelCase, upperFirst } from 'lodash-es';
import { Duration } from 'luxon';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import { Writable } from 'node:stream';
import sharp, { type Sharp } from 'sharp';
import { Exif } from 'src/database.js';
import { AssetEditActionItem } from 'src/dtos/editing.dto.js';
import {
  AacProfile,
  Av1Profile,
  ColorMatrix,
  ColorPrimaries,
  ColorTransfer,
  DvProfile,
  DvSignalCompatibility,
  H264Profile,
  HevcProfile,
  LogLevel,
} from 'src/enum.js';
import { LoggingRepository } from 'src/repositories/logging.repository.js';
import type {
  Bitmap,
  GenerateThumbhashOptions,
  GenerateThumbnailOptions,
  ImageDimensions,
  ProbeOptions,
  TranscodeCommand,
  TransformOptions,
  VideoInfo,
  VideoPacketInfo,
} from 'src/types.js';
import { handlePromiseError } from 'src/utils/misc.js';
import { createAffineMatrix } from 'src/utils/transform.js';

const probe = (input: string, options: string[]): Promise<FfprobeData> =>
  new Promise((resolve, reject) =>
    ffmpeg.ffprobe(input, options, (error, data) => (error ? reject(error) : resolve(data))),
  );

const pascalCase = (str: string) => upperFirst(camelCase(str.toLowerCase()));

const ROTATIONS: Record<number, Step | undefined> = { 90: 'rotate90', 180: 'rotate180', 270: 'rotate270' };

/** An 8-bit sRGB bitmap held by Sharp, used for edits the native pipeline does not provide. */
export type RawImage = { data: Buffer; info: { width: number; height: number; channels: 1 | 2 | 3 | 4 } };

/** Straightening and non-neutral light/colour adjustments are rendered with Sharp instead of natively. */
export const hasFineEdits = (edits?: AssetEditActionItem[]): edits is AssetEditActionItem[] =>
  !!edits &&
  edits.some(
    (edit) =>
      (edit.action === 'straighten' && edit.parameters.angle !== 0) ||
      (edit.action === 'adjust' && !isNeutralPhotoAdjustments(edit.parameters as PhotoAdjustments)),
  );

type ProgressEvent = {
  frames: number;
  currentFps: number;
  currentKbps: number;
  targetSize: number;
  timemark: string;
  percent?: number;
};

export type EmbeddedImage = {
  tag: string;
  buffer: Buffer;
  photometricInterpretation?: number;
};

@Injectable()
export class MediaRepository {
  private fineRenders = new WeakMap<Bitmap, Map<string, Promise<RawImage>>>();

  constructor(private logger: LoggingRepository) {
    this.logger.setContext(MediaRepository.name);
  }

  /**
  @param input file path to the input image
  @param tags binary tags to read, e.g. `PreviewImage`
  @returns every copy of each tag across the file's IFDs and maker notes, ordered by `tags`, then by file order
  @throws if the file cannot be read
  */
  async getEmbeddedImages(input: string, tags: string[]): Promise<EmbeddedImage[]> {
    // tags are named explicitly because -all skips some, e.g. JpgFromRaw in RW2
    const result = await exiftool.read(input, {
      readArgs: ['-g1', '-a', '-n', '-b', '-PhotometricInterpretation', ...tags.map((tag) => `-${tag}`)],
    });
    const groups = Object.values(result).filter(
      (value): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value),
    );

    return tags.flatMap((tag) =>
      groups.flatMap((group) => {
        const data = group[tag];
        if (typeof data !== 'string') {
          return [];
        }

        const buffer = Buffer.from(data.replace(/^base64:/, ''), 'base64');
        return { tag, buffer, photometricInterpretation: group.PhotometricInterpretation as number | undefined };
      }),
    );
  }

  async writeExif(tags: Partial<Exif>, output: string): Promise<boolean> {
    try {
      const originalDateTime =
        tags.dateTimeOriginal &&
        ExifDateTime.fromMillis(tags.dateTimeOriginal.getTime(), { zone: tags.timeZone ?? 'UTC' });
      const modifiedDateTime =
        tags.modifyDate && ExifDateTime.fromMillis(tags.modifyDate.getTime(), { zone: tags.timeZone ?? 'UTC' });
      const tagsToWrite: WriteTags = {
        ExifImageWidth: tags.exifImageWidth,
        ExifImageHeight: tags.exifImageHeight,
        DateTimeOriginal: originalDateTime,
        OffsetTimeOriginal: originalDateTime?.toDateTime().toFormat('ZZ'),
        ModifyDate: modifiedDateTime,
        OffsetTime: modifiedDateTime?.toDateTime().toFormat('ZZ'),
        TimeZone: tags.timeZone,
        GPSLatitude: tags.latitude,
        GPSLongitude: tags.longitude,
        ProjectionType: tags.projectionType,
        ImageDescription: tags.description,
        Description: tags.description,
        Subject: tags.tags,
        City: tags.city,
        Country: tags.country,
        Make: tags.make,
        Model: tags.model,
        LensModel: tags.lensModel,
        Fnumber: tags.fNumber?.toFixed(1),
        FocalLength: tags.focalLength?.toFixed(1),
        ISO: tags.iso,
        ExposureTime: tags.exposureTime,
        ProfileDescription: tags.profileDescription,
        ColorSpace: tags.colorspace,
        Rating: tags.rating === null ? 0 : tags.rating,
        // specially convert Orientation to numeric Orientation# for exiftool
        'Orientation#': tags.orientation ? Number(tags.orientation) : undefined,
      };

      const definedTags = Object.fromEntries(Object.entries(tagsToWrite).filter(([, value]) => value !== undefined));
      await exiftool.write(output, definedTags, {
        ignoreMinorErrors: true,
        writeArgs: ['-overwrite_original'],
      });
      return true;
    } catch (error: any) {
      this.logger.warn(`Could not write exif data to image: ${error.message}`);
      return false;
    }
  }

  async copyTagGroup(tagGroup: string, source: string, target: string): Promise<boolean> {
    try {
      await exiftool.write(
        target,
        {},
        {
          ignoreMinorErrors: true,
          writeArgs: ['-TagsFromFile', source, `-${tagGroup}:all>${tagGroup}:all`, '-overwrite_original'],
        },
      );
      return true;
    } catch (error: any) {
      this.logger.warn(`Could not copy tag data to image: ${error.message}`);
      return false;
    }
  }

  async decodeImage(input: string | Buffer, options: Decode): Promise<Bitmap> {
    const bitmap = await decodeImage(input, options);
    // the pixels are outside the JS heap, so they are freed by scope rather than left to the garbage collector
    return Object.assign(bitmap, { [Symbol.dispose]: () => bitmap.close() });
  }

  private transform({ size, fit = 'outside', edits = [] }: TransformOptions): Transform {
    const crop = edits.find((edit) => edit.action === 'crop')?.parameters;
    const steps: Step[] = [];
    for (const edit of edits) {
      if (edit.action === 'rotate') {
        const step = ROTATIONS[edit.parameters.angle];
        if (step) {
          steps.push(step);
        }
      } else if (edit.action === 'mirror') {
        steps.push(edit.parameters.axis === 'horizontal' ? 'mirrorHorizontal' : 'mirrorVertical');
      }
    }

    return { crop: crop && { left: crop.x, top: crop.y, width: crop.width, height: crop.height }, steps, size, fit };
  }

  async generateThumbnail(image: Bitmap, options: GenerateThumbnailOptions, output: string): Promise<void> {
    const { size, fit, edits, ...encode } = options;
    if (!hasFineEdits(edits)) {
      return image.save(output, encode, this.transform({ size, fit, edits }));
    }

    // Straightening and light/colour adjustments are not native steps: render them once in sRGB, then encode.
    const edited = await this.renderFineEdits(image, edits);
    await this.encodeRaw(this.resize(edited, size, fit), encode).toFile(output);
  }

  async generateThumbhash(image: Bitmap, options: GenerateThumbhashOptions): Promise<Buffer> {
    const { rgbaToThumbHash } = await import('thumbhash');
    if (hasFineEdits(options.edits)) {
      const edited = await this.renderFineEdits(image, options.edits);
      const { data, info } = await this.resize(edited, 100, 'inside')
        .toColourspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return Buffer.from(rgbaToThumbHash(info.width, info.height, data));
    }
    const { data, width, height } = await image.pixels(this.transform({ ...options, fit: 'inside', size: 100 }));
    return Buffer.from(rgbaToThumbHash(width, height, data));
  }

  /** One sRGB render per bitmap and edit list, shared by the thumbhash, thumbnail, preview and full-size outputs. */
  private renderFineEdits(image: Bitmap, edits: AssetEditActionItem[]): Promise<RawImage> {
    let renders = this.fineRenders.get(image);
    if (!renders) {
      renders = new Map();
      this.fineRenders.set(image, renders);
    }
    const key = JSON.stringify(edits);
    let render = renders.get(key);
    if (!render) {
      render = image
        .pixels({ steps: [], fit: 'outside' })
        .then(({ data, width, height }) => this.applyEdits({ data, info: { width, height, channels: 4 } }, edits));
      renders.set(key, render);
    }
    return render;
  }

  /* Resamples in linear light; averaging gamma-encoded values darkens the result and loses detail. */
  private resize(image: RawImage, size?: number, fit: 'inside' | 'outside' = 'outside'): Sharp {
    const pipeline = this.raw(image);
    return size ? pipeline.pipelineColorspace('scrgb').resize(size, size, { fit, withoutEnlargement: true }) : pipeline;
  }

  private encodeRaw(pipeline: Sharp, { format, quality, progressive, effort }: Encode): Sharp {
    const encoder = pipeline.toColourspace('srgb').withIccProfile('srgb');
    switch (format) {
      case 'webp': {
        return encoder.webp({ quality, effort: { low: 2, medium: 4, high: 5, max: 6 }[effort] });
      }
      case 'jxl': {
        return encoder.jxl({ quality, effort: { low: 3, medium: 5, high: 7, max: 9 }[effort] });
      }
      default: {
        // this is default in libvips (except the threshold is 90), but we need to set it manually in sharp
        return encoder.jpeg({ quality, progressive, chromaSubsampling: quality >= 80 ? '4:4:4' : '4:2:0' });
      }
    }
  }

  private edit(pipeline: Sharp, edits: AssetEditActionItem[]): Sharp {
    const crop = edits.find((edit) => edit.action === 'crop');
    if (crop) {
      pipeline = pipeline.extract({
        left: Math.round(crop.parameters.x),
        top: Math.round(crop.parameters.y),
        width: Math.round(crop.parameters.width),
        height: Math.round(crop.parameters.height),
      });
    }

    const affineEditOperations = edits.filter((edit) => edit.action === 'rotate' || edit.action === 'mirror');
    if (affineEditOperations.length > 0) {
      const { a, b, c, d } = createAffineMatrix(affineEditOperations);
      pipeline = pipeline.affine([
        [a, b],
        [c, d],
      ]);
    }

    return pipeline;
  }

  /** Applies every edit, including straightening and light/colour adjustments, to an sRGB bitmap. */
  async applyEdits(image: RawImage, edits: AssetEditActionItem[]): Promise<RawImage> {
    if (edits.length === 0) {
      return image;
    }

    const straighten = edits.find((edit) => edit.action === 'straighten');
    if (straighten && straighten.parameters.angle !== 0) {
      const { width, height } = image.info;
      const { cropWidth, cropHeight } = straightenGeometry(width, height, straighten.parameters.angle);
      const rotated = await this.raw(image)
        .rotate(straighten.parameters.angle)
        .raw()
        .toBuffer({ resolveWithObject: true });
      // Crop inside the rotated source, then resample once to retain the original coordinate space.
      // Two pixels of margin keep the interpolation boundary out of the saved photograph.
      image = await this.raw(rotated)
        .extract({
          left: Math.floor((rotated.info.width - cropWidth) / 2),
          top: Math.floor((rotated.info.height - cropHeight) / 2),
          width: cropWidth,
          height: cropHeight,
        })
        .resize(width, height, { fit: 'fill' })
        .raw()
        .toBuffer({ resolveWithObject: true });
    }

    const crop = edits.find((edit) => edit.action === 'crop');
    if (crop) image = await this.edit(this.raw(image), [crop]).raw().toBuffer({ resolveWithObject: true });
    const affineEdits = edits.filter((edit) => edit.action === 'rotate' || edit.action === 'mirror');
    if (affineEdits.length > 0) {
      const { a, b, c, d } = createAffineMatrix(affineEdits);
      const reflected = a * d < b * c;
      const angle = ((Math.round((Math.atan2(reflected ? c : -b, a) * 180) / Math.PI) % 360) + 360) % 360;
      // Orthogonal permutations must not interpolate a black border into the photograph.
      // Materialize the crop first: Sharp applies flips before rotation regardless of call order.
      image = await this.raw(image).flip(reflected).rotate(angle).raw().toBuffer({ resolveWithObject: true });
    }
    const adjustEdit = edits.find((edit) => edit.action === 'adjust');
    // The DTO validates `filter` against the PhotoFilter names.
    const adjust = adjustEdit && { parameters: adjustEdit.parameters as PhotoAdjustments };
    if (adjust && !isNeutralPhotoAdjustments(adjust.parameters)) {
      const rgba = await this.raw(image)
        .toColourspace('srgb')
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      applyPhotoAdjustments(rgba.data, adjust.parameters);
      image = rgba;
    }
    return image;
  }

  /** Decodes an original in its displayed orientation (sRGB) and applies its saved edits. */
  async renderEdited(input: string, edits: AssetEditActionItem[], limitInputPixels?: number): Promise<RawImage> {
    const image = await sharp(input, limitInputPixels ? { limitInputPixels } : undefined)
      .autoOrient()
      .toColourspace('srgb')
      .raw()
      .toBuffer({ resolveWithObject: true });
    return this.applyEdits(image, edits);
  }

  async renderEditedCopy(input: string, edits: AssetEditActionItem[], output: string): Promise<ImageDimensions> {
    const result = await this.renderEdited(input, edits);
    const encoder = this.raw(result).withIccProfile('srgb');
    if (/\.jpe?g$/i.test(output)) encoder.jpeg({ quality: 95, chromaSubsampling: '4:4:4' });
    if (/\.webp$/i.test(output)) encoder.webp({ quality: 95 });
    await encoder.toFile(output);
    return { width: result.info.width, height: result.info.height };
  }

  async identifyEditedCopy(output: string, uuid: string, description: string): Promise<void> {
    await exiftool.write(
      output,
      { DocumentID: `uuid:${uuid}`, ImageDescription: description, Description: description },
      {
        ignoreMinorErrors: true,
        writeArgs: ['-overwrite_original'],
      },
    );
  }

  async copyPhotoMetadata(source: string, output: string, sidecar?: string): Promise<void> {
    for (const input of [source, sidecar]) {
      if (!input) continue;
      await exiftool.write(
        output,
        {},
        {
          ignoreMinorErrors: true,
          writeArgs: ['-TagsFromFile', input, '-all:all', '--ICC_Profile:all', '-overwrite_original'],
        },
      );
    }
    // Embedded previews and face regions describe the source pixels, not the new image.
    await exiftool.write(
      output,
      { 'Orientation#': 1 },
      {
        ignoreMinorErrors: true,
        writeArgs: [
          '-ThumbnailImage=',
          '-PreviewImage=',
          '-JpgFromRaw=',
          '-XMP-mwg-rs:RegionInfo=',
          '-XMP-MP:Regions=',
          '-overwrite_original',
        ],
      },
    );
  }

  private raw({ data, info }: RawImage): Sharp {
    const { width, height, channels } = info;
    return sharp(data, {
      raw: { width, height, channels },
      limitInputChannels: false,
      limitInputPixels: false,
      unlimited: true,
    });
  }

  async generateThumbhash(image: Bitmap, options: GenerateThumbhashOptions): Promise<Buffer> {
    const { rgbaToThumbHash } = await import('thumbhash');
    const { data, width, height } = await image.pixels(this.transform({ ...options, fit: 'inside', size: 100 }));
    return Buffer.from(rgbaToThumbHash(width, height, data));
  }

  async probe(input: string, options?: ProbeOptions): Promise<VideoInfo> {
    const results = await probe(input, options?.countFrames ? ['-count_packets'] : []); // gets frame count quickly: https://stackoverflow.com/a/28376817
    return {
      format: {
        formatName: results.format.format_name,
        formatLongName: results.format.format_long_name,
        duration: this.parseFloat(results.format.duration),
        bitrate: this.parseInt(results.format.bit_rate),
        isFragmented: this.isFragmented(results),
      },
      videoStreams: results.streams
        .filter((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
        .sort((a, b) => this.compareStreams(a, b))
        .map((stream) => {
          const height = this.parseInt(stream.height);
          const dar = this.getDar(stream.display_aspect_ratio);
          const timeBase = this.parseRational(stream.time_base);
          return {
            index: stream.index,
            height,
            width: dar ? Math.round(height * dar) : this.parseInt(stream.width),
            codecName: stream.codec_name === 'h265' ? 'hevc' : (stream.codec_name ?? null),
            profile: this.parseVideoProfile(stream.codec_name, stream.profile as string | undefined) ?? null,
            level: this.parseOptionalInt(stream.level),
            frameCount: this.parseInt(options?.countFrames ? stream.nb_read_packets : stream.nb_frames),
            frameRate: this.parseFrameRate(stream.avg_frame_rate ?? stream.r_frame_rate),
            timeBase: timeBase?.den ?? null,
            timeBaseNum: timeBase?.num ?? null,
            rotation: this.parseInt(stream.rotation),
            bitrate: this.parseInt(stream.bit_rate),
            pixelFormat: stream.pix_fmt || 'yuv420p',
            colorPrimaries: this.parseEnum(ColorPrimaries, stream.color_primaries) ?? ColorPrimaries.Unknown,
            colorMatrix: this.parseEnum(ColorMatrix, stream.color_space) ?? ColorMatrix.Unknown,
            colorTransfer: this.parseEnum(ColorTransfer, stream.color_transfer) ?? ColorTransfer.Unknown,
            dvProfile: this.parseOptionalInt(stream.dv_profile) as DvProfile | null,
            dvLevel: this.parseOptionalInt(stream.dv_level),
            dvBlSignalCompatibilityId: this.parseOptionalInt(
              stream.dv_bl_signal_compatibility_id,
            ) as DvSignalCompatibility | null,
          };
        }),
      audioStreams: results.streams
        .filter((stream) => stream.codec_type === 'audio' && stream.codec_name !== 'unknown')
        .sort((a, b) => this.compareStreams(a, b))
        .map((stream) => ({
          index: stream.index,
          codecName: stream.codec_name ?? null,
          profile:
            stream.codec_name === 'aac' ? this.parseEnum(AacProfile, stream.profile as string | undefined) : null,
          bitrate: this.parseInt(stream.bit_rate),
        })),
    };
  }

  /**
  Needed for accurate segments, especially when remuxing, seeking and/or VFR is involved.
  Scanning packets for keyframes in JS is much faster than -skip_frame nokey since it avoids decoding the video.
  */
  probePackets(input: string, streamIndex: number): Promise<VideoPacketInfo | null> {
    const ffprobe = spawn(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        String(streamIndex),
        '-show_entries',
        'packet=pts,duration,flags',
        '-of',
        'csv=p=0',
        input,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );

    let totalDuration = 0;
    const keyframePts: number[] = [];
    const keyframeAccDuration: number[] = [];
    const keyframeOwnDuration: number[] = [];
    const postDiscard: { pts: number; duration: number }[] = [];
    const parseLine = (line: string) => {
      if (!line) {
        return;
      }
      const [ptsStr, durationStr, flags] = line.split(',', 3);
      const pts = Number.parseInt(ptsStr);
      const duration = Number.parseInt(durationStr);
      if (Number.isNaN(pts) || Number.isNaN(duration) || !flags) {
        return;
      }
      // Discarded packets don't contribute to packet count, but still contribute to video duration
      totalDuration += duration;
      if (flags[1] !== 'D') {
        postDiscard.push({ pts, duration });
      }

      if (flags[0] !== 'K') {
        return;
      }

      keyframePts.push(pts);
      keyframeAccDuration.push(totalDuration);
      // VFR content can have variable duration keyframes,
      // so we need to track their duration separately for accurate segment boundaries.
      // Non-keyframes are accounted for in totalDuration.
      keyframeOwnDuration.push(duration);
    };

    let stderr = '';
    let remainder = '';
    ffprobe.stderr.setEncoding('utf8');
    ffprobe.stderr.on('data', (chunk: string) => (stderr += chunk));
    ffprobe.stdout.setEncoding('utf8');
    ffprobe.stdout.on('data', (chunk: string) => {
      const lines = chunk.split('\n');
      lines[0] = remainder + lines[0];
      remainder = lines.pop() as string;
      for (const line of lines) {
        parseLine(line);
      }
    });

    return new Promise<VideoPacketInfo | null>((resolve, reject) => {
      ffprobe.on('error', reject);
      ffprobe.on('close', (code) => {
        if (code !== 0) {
          return reject(new Error(`ffprobe exited with code ${code}: ${stderr.trim()}`));
        }
        parseLine(remainder);
        if (postDiscard.length === 0) {
          return resolve(null);
        }

        resolve({
          totalDuration,
          packetCount: postDiscard.length,
          outputFrames: this.cfrOutputFrames(postDiscard, postDiscard.length / totalDuration),
          keyframePts,
          keyframeAccDuration,
          keyframeOwnDuration,
        });
      });
    });
  }

  transcode(input: string, output: string | Writable, options: TranscodeCommand): Promise<void> {
    if (!options.twoPass) {
      return new Promise((resolve, reject) => {
        this.configureFfmpegCall(input, output, options)
          .on('error', reject)
          .on('end', () => resolve())
          .run();
      });
    }

    if (typeof output !== 'string') {
      throw new TypeError('Two-pass transcoding does not support writing to a stream');
    }

    // two-pass allows for precise control of bitrate at the cost of running twice
    // recommended for vp9 for better quality and compression
    return new Promise((resolve, reject) => {
      // first pass output is not saved as only the .log file is needed
      this.configureFfmpegCall(input, '/dev/null', options)
        .addOptions('-pass', '1')
        .addOptions('-passlogfile', output)
        .addOptions('-f null')
        .on('error', reject)
        .on('end', () => {
          // second pass
          this.configureFfmpegCall(input, output, options)
            .addOptions('-pass', '2')
            .addOptions('-passlogfile', output)
            .on('error', reject)
            .on('end', () => handlePromiseError(fs.unlink(`${output}-0.log`), this.logger))
            .on('end', () => handlePromiseError(fs.rm(`${output}-0.log.mbtree`, { force: true }), this.logger))
            .on('end', () => resolve())
            .run();
        })
        .run();
    });
  }

  async getVideoFrame(input: string, options: TranscodeCommand): Promise<Buffer> {
    const chunks: Buffer[] = [];
    const output = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        chunks.push(chunk);
        callback();
      },
    });
    await this.transcode(input, output, options);
    return Buffer.concat(chunks);
  }

  getImageMetadata(input: string | Buffer): Promise<ImageDimensions> {
    return imageDimensions(input);
  }

  private configureFfmpegCall(input: string, output: string | Writable, options: TranscodeCommand) {
    const ffmpegCall = ffmpeg(input, { niceness: 10 })
      .inputOptions(options.inputOptions)
      .outputOptions(options.outputOptions)
      .output(output)
      .on('start', (command: string) => this.logger.debug(command))
      .on('error', (error, _, stderr) => this.logger.error(stderr || error));

    const { frameCount, percentInterval } = options.progress;
    const frameInterval = Math.ceil(frameCount / (100 / percentInterval));
    if (this.logger.isLevelEnabled(LogLevel.Debug) && frameCount && frameInterval) {
      let lastProgressFrame: number = 0;
      ffmpegCall.on('progress', (progress: ProgressEvent) => {
        if (progress.frames - lastProgressFrame < frameInterval) {
          return;
        }

        lastProgressFrame = progress.frames;
        const percent = ((progress.frames / frameCount) * 100).toFixed(2);
        const ms = progress.currentFps ? Math.floor((frameCount - progress.frames) / progress.currentFps) * 1000 : 0;
        const duration = ms ? Duration.fromMillis(ms).rescale().toHuman({ unitDisplay: 'narrow' }) : '';
        const outputText = output instanceof Writable ? 'stream' : output.split('/').pop();
        this.logger.debug(
          `Transcoding ${percent}% done${duration ? `, estimated ${duration} remaining` : ''} for output ${outputText}`,
        );
      });
    }

    return ffmpegCall;
  }

  private isFragmented({ format, streams }: FfprobeData): boolean {
    const video = streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
    return format.format_long_name === 'QuickTime / MOV' && !!video && this.parseInt(video.nb_frames) === 0;
  }

  private parseInt(value: string | number | undefined): number {
    return Number.parseInt(value as string) || 0;
  }

  private parseFloat(value: string | number | undefined): number {
    // eslint-disable-next-line unicorn/prefer-number-coercion
    return Number.parseFloat(value as string) || 0;
  }

  private parseOptionalInt(value: string | number | undefined): number | null {
    const parsed = Number.parseInt(value as string);
    return Number.isNaN(parsed) ? null : parsed;
  }

  private parseEnum<E extends Record<string, number | string>>(enumObj: E, value?: string) {
    return value && typeof value === 'string'
      ? ((enumObj[pascalCase(value)] as Extract<E[keyof E], number> | undefined) ?? null)
      : null;
  }

  /** Parse a rational like "60000/1001" or "1/600" into `{ num, den }`. */
  private parseRational(value: string | undefined): { num: number; den: number } | null {
    if (value) {
      const [num, den = 1] = value.split('/').map(Number);
      if (num && den) {
        return { num, den };
      }
    }
    return null;
  }

  private parseFrameRate(value: string | undefined): number | null {
    const r = this.parseRational(value);
    return r ? r.num / r.den : null;
  }

  private getDar(dar: string | undefined): number {
    if (dar) {
      const [darW, darH] = dar.split(':').map(Number);
      if (darW && darH) {
        return darW / darH;
      }
    }

    return 0;
  }

  private parseVideoProfile(codec?: string, profile?: string) {
    switch (codec) {
      case 'h264': {
        return this.parseEnum(H264Profile, profile);
      }
      case 'h265':
      case 'hevc': {
        return this.parseEnum(HevcProfile, profile);
      }
      case 'av1': {
        return this.parseEnum(Av1Profile, profile);
      }
      default: {
        return null;
      }
    }
  }

  private compareStreams(a: FfprobeStream, b: FfprobeStream): number {
    const d = (b.disposition?.default ?? 0) - (a.disposition?.default ?? 0);
    if (d !== 0) {
      return d;
    }
    return this.parseInt(b.bit_rate) - this.parseInt(a.bit_rate);
  }

  /* Ported from https://code.ffmpeg.org/FFmpeg/FFmpeg/src/commit/5c44245878e235ae64fe87fb9877644856d33d1d/fftools/ffmpeg_filter.c
   * SPDX-License-Identifier: LGPL-2.1-or-later
   * Copyright (c) FFmpeg authors and contributors — https://ffmpeg.org/
   * Modifications: TS port operating on probe-derived packet metadata rather than decoded AVFrames. */
  private cfrOutputFrames(packets: { pts: number; duration: number }[], slotsPerTick: number) {
    packets.sort((a, b) => a.pts - b.pts);
    const firstPts = packets[0].pts;
    let outputFrames = 0;
    let nextPts = 0;
    const history = [0, 0, 0];
    for (const pkt of packets) {
      const syncIpts = (pkt.pts - firstPts) * slotsPerTick;
      const duration = pkt.duration * slotsPerTick;
      let delta0 = syncIpts - nextPts;
      const delta = delta0 + duration;

      if (delta0 < 0 && delta > 0) {
        delta0 = 0;
      }

      let nb = 1;
      let nbPrev = 0;
      if (delta < -1.1) {
        nb = 0;
      } else if (delta > 1.1) {
        nb = Math.round(delta);
        if (delta0 > 1.1) {
          nbPrev = Math.round(delta0 - 0.6);
        }
      }
      outputFrames += nb;
      nextPts += nb;
      history[2] = history[1];
      history[1] = history[0];
      history[0] = nbPrev;
    }
    const median = history.sort((a, b) => a - b)[1];
    return outputFrames + median;
  }
}
