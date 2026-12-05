/** Version 1: gamma-encoded sRGB, geometry/straighten -> tone -> colour -> filter. */
export const PHOTO_LIGHT_KEYS = [
  "brightness",
  "contrast",
  "highlights",
  "shadows",
  "whitePoint",
  "blackPoint",
] as const;
export const PHOTO_COLOR_KEYS = ["saturation", "temperature", "tint"] as const;
export const PHOTO_RETOUCH_PREVIEW_EDGE = 256;
export type PhotoLightAdjustments = Record<(typeof PHOTO_LIGHT_KEYS)[number], number>;
export type PhotoRetouchResult =
  | { status: "ready"; light: PhotoLightAdjustments }
  | { status: "unavailable" | "uncertain" };
export const PHOTO_ADJUSTMENT_KEYS = [
  ...PHOTO_LIGHT_KEYS,
  ...PHOTO_COLOR_KEYS,
] as const;
export type PhotoAdjustmentKey = (typeof PHOTO_ADJUSTMENT_KEYS)[number];
export const PHOTO_FILTERS = [
  "original",
  "monochrome",
  "warm",
  "cool",
  "soft",
] as const;
export type PhotoFilter = (typeof PHOTO_FILTERS)[number];
export type PhotoAdjustments = Record<PhotoAdjustmentKey, number> & {
  version: 1;
  filter: PhotoFilter;
  intensity: number;
};

export const defaultPhotoAdjustments = (): PhotoAdjustments => ({
  version: 1,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whitePoint: 0,
  blackPoint: 0,
  saturation: 0,
  temperature: 0,
  tint: 0,
  filter: "original",
  intensity: 100,
});

export const isNeutralPhotoAdjustments = (
  settings: PhotoAdjustments,
): boolean =>
  PHOTO_ADJUSTMENT_KEYS.every((key) => settings[key] === 0) &&
  (settings.filter === "original" || settings.intensity === 0);

/** Persist a selected filter even at zero strength, so reopening restores the controls. */
export const hasPhotoAdjustments = (settings: PhotoAdjustments): boolean =>
  PHOTO_ADJUSTMENT_KEYS.some((key) => settings[key] !== 0) ||
  settings.filter !== "original" ||
  settings.intensity !== 100;

const clamp = (value: number, min = 0, max = 1) =>
  Math.max(min, Math.min(max, value));
const luminance = (r: number, g: number, b: number) =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Operates in place on RGB/RGBA 8-bit pixels. Alpha is never changed. No canvas/Node dependency. */
export function applyPhotoAdjustments(
  pixels: Uint8Array | Uint8ClampedArray,
  settings: PhotoAdjustments,
  channels: 3 | 4 = 4,
): void {
  if (isNeutralPhotoAdjustments(settings)) return;
  const tone = new Float64Array(4097);
  const brightness = settings.brightness / 100;
  const contrast = 2 ** (settings.contrast / 100);
  for (let i = 0; i < tone.length; i++) {
    const x = i / 4096;
    // The smooth masks do not introduce knees or a hard shadow/highlight threshold.
    let y = x + brightness * 0.25;
    y += (settings.shadows / 100) * 0.3 * (1 - x) ** 3;
    y += (settings.highlights / 100) * 0.3 * x ** 3;
    y += (settings.blackPoint / 100) * 0.2 * (1 - x) ** 4;
    y += (settings.whitePoint / 100) * 0.2 * x ** 4;
    tone[i] = Math.max(
      i === 0 ? 0 : tone[i - 1],
      clamp((y - 0.5) * contrast + 0.5),
    );
  }
  const saturation = 1 + settings.saturation / 100;
  const temperature = settings.temperature / 100;
  const tint = settings.tint / 100;
  // Positive tint moves toward magenta, negative tint toward green.
  const redGain = 2 ** (0.35 * temperature + 0.12 * tint);
  const greenGain = 2 ** (-0.24 * tint);
  const blueGain = 2 ** (-0.35 * temperature + 0.12 * tint);
  const intensity =
    settings.filter === "original" ? 0 : settings.intensity / 100;
  for (let i = 0; i < pixels.length; i += channels) {
    if (channels === 4 && pixels[i + 3] === 0) continue;
    let r = pixels[i] / 255,
      g = pixels[i + 1] / 255,
      b = pixels[i + 2] / 255;
    const luma = luminance(r, g, b);
    const index = luma * 4096;
    const low = Math.floor(index);
    const adjusted =
      tone[low] + (tone[Math.min(low + 1, 4096)] - tone[low]) * (index - low);
    // Add an achromatic delta: a neutral image remains neutral, including pure black.
    const delta = adjusted - luma;
    r = clamp(r + delta) * redGain;
    g = clamp(g + delta) * greenGain;
    b = clamp(b + delta) * blueGain;
    const neutral = luminance(r, g, b);
    r = clamp(neutral + (r - neutral) * saturation);
    g = clamp(neutral + (g - neutral) * saturation);
    b = clamp(neutral + (b - neutral) * saturation);
    let fr = r,
      fg = g,
      fb = b;
    switch (settings.filter) {
      case "monochrome":
        fr = fg = fb = luminance(r, g, b);
        break;
      case "warm":
        fr = clamp(r * 1.08 + 0.015);
        fb = clamp(b * 0.92);
        break;
      case "cool":
        fr = clamp(r * 0.93);
        fb = clamp(b * 1.08 + 0.015);
        break;
      case "soft":
        fr = 0.08 + r * 0.86;
        fg = 0.08 + g * 0.86;
        fb = 0.08 + b * 0.86;
        break;
    }
    pixels[i] = Math.round(clamp(r + (fr - r) * intensity) * 255);
    pixels[i + 1] = Math.round(clamp(g + (fg - g) * intensity) * 255);
    pixels[i + 2] = Math.round(clamp(b + (fb - b) * intensity) * 255);
  }
}

/** Analyse unadjusted, cropped RGBA pixels. Return absolute light settings, never incremental deltas. */
export function suggestPhotoLight(
  pixels: Uint8Array | Uint8ClampedArray,
): PhotoLightAdjustments {
  const histogram = new Uint32Array(256);
  let count = 0,
    sum = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const value = Math.round(
      luminance(pixels[i], pixels[i + 1], pixels[i + 2]),
    );
    histogram[value]++;
    sum += value;
    count++;
  }
  const result = {
    brightness: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whitePoint: 0,
    blackPoint: 0,
  };
  if (count === 0) return result;
  const percentile = (fraction: number) => {
    let seen = 0;
    for (let i = 0; i < 256; i++) {
      seen += histogram[i];
      if (seen >= count * fraction) return i / 255;
    }
    return 1;
  };
  const low = percentile(0.01),
    high = percentile(0.99),
    mean = sum / count / 255;
  result.brightness = Math.round(clamp((0.48 - mean) * 70, -25, 25));
  if (high - low < 0.04) return result;
  result.contrast = Math.round(clamp((0.75 - (high - low)) * 30, -10, 15));
  result.shadows = Math.round(clamp((0.25 - percentile(0.2)) * 60, 0, 18));
  result.highlights = Math.round(clamp((0.78 - percentile(0.85)) * 45, -15, 0));
  result.whitePoint = Math.round(clamp((0.96 - high) * 25, 0, 12));
  result.blackPoint = Math.round(clamp(-low * 25, -10, 0));
  return result;
}
