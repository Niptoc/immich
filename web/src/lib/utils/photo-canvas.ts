import { straightenGeometry, applyPhotoAdjustments, type PhotoAdjustments } from '@immich/sdk';

type Dimensions = { width: number; height: number };
export type PhotoRegion = Dimensions & { x: number; y: number };

export function photoCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

export function photoContext(canvas: HTMLCanvasElement) {
  const context = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
  if (!context) throw new Error('Photo canvas is unavailable');
  return context;
}

const bases = new WeakMap<HTMLImageElement, { key: string; canvas: HTMLCanvasElement }>();

/** Fine rotation fills the original coordinate space, just like the server. */
export function photoBase(image: HTMLImageElement, source: Dimensions, angle: number, maxEdge = 1280) {
  const key = `${image.src}:${source.width}:${source.height}:${angle}:${maxEdge}`;
  const cached = bases.get(image);
  if (cached?.key === key) return cached.canvas;
  const scale = Math.min(1, maxEdge / Math.max(source.width, source.height));
  const canvas = photoCanvas(source.width * scale, source.height * scale);
  const context = photoContext(canvas);
  const geometry = straightenGeometry(source.width, source.height, angle);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.scale(geometry.scaleX, geometry.scaleY);
  context.rotate((angle * Math.PI) / 180);
  context.drawImage(image, -canvas.width / 2, -canvas.height / 2, canvas.width, canvas.height);
  bases.set(image, { key, canvas });
  return canvas;
}

export function drawPhotoAdjustments(canvas: HTMLCanvasElement, base: HTMLCanvasElement, settings: PhotoAdjustments) {
  canvas.width = base.width;
  canvas.height = base.height;
  const context = photoContext(canvas);
  const pixels = photoContext(base).getImageData(0, 0, base.width, base.height);
  applyPhotoAdjustments(pixels.data, settings);
  context.putImageData(pixels, 0, 0);
}

/** Crop is normalized in unmirrored source space; rotate/mirror only permute pixels. */
export function photoVisibleRegion(
  base: HTMLCanvasElement,
  crop: PhotoRegion,
  rotation = 0,
  horizontal = false,
  vertical = false,
  maxEdge = 240,
) {
  const width = Math.max(1, crop.width * base.width);
  const height = Math.max(1, crop.height * base.height);
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const w = width * scale,
    h = height * scale;
  const swap = rotation % 180 !== 0;
  const canvas = photoCanvas(swap ? h : w, swap ? w : h);
  const context = photoContext(canvas);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((rotation * Math.PI) / 180);
  context.scale(horizontal ? -1 : 1, vertical ? -1 : 1);
  context.drawImage(base, crop.x * base.width, crop.y * base.height, width, height, -w / 2, -h / 2, w, h);
  return canvas;
}
