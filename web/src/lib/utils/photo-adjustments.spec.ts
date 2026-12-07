import { applyPhotoAdjustments, defaultPhotoAdjustments, PHOTO_ADJUSTMENT_KEYS, suggestPhotoLight } from '@immich/sdk';

const render = (pixels: number[], settings = {}) => {
  const output = new Uint8ClampedArray(pixels);
  applyPhotoAdjustments(output, { ...defaultPhotoAdjustments(), ...settings });
  return [...output];
};

describe('shared sRGB photo adjustments', () => {
  it('is an exact no-op at neutral settings, including alpha and hidden RGB', () => {
    const pixels = [0, 25, 255, 0, 150, 78, 45, 127, 255, 255, 255, 255];
    expect(render(pixels)).toEqual(pixels);
  });

  it.each(PHOTO_ADJUSTMENT_KEYS)('bounds %s at both extremes without changing alpha', (key) => {
    const pixels = [0, 0, 0, 20, 90, 120, 70, 127, 255, 255, 255, 255];
    for (const value of [-100, 100]) {
      const result = render(pixels, { [key]: value });
      expect(result.filter((_, i) => i % 4 === 3)).toEqual([20, 127, 255]);
      expect(result.every((v) => Number.isFinite(v) && v >= 0 && v <= 255)).toBe(true);
    }
  });

  it('targets shadows and highlights separately and keeps neutral greys achromatic', () => {
    const pixels = [40, 40, 40, 255, 215, 215, 215, 255];
    const shadows = render(pixels, { shadows: 50 });
    const highlights = render(pixels, { highlights: -50 });
    expect(shadows[0] - 40).toBeGreaterThan(shadows[4] - 215);
    expect(215 - highlights[4]).toBeGreaterThan(40 - highlights[0]);
    expect(shadows[0]).toBe(shadows[1]);
    expect(highlights[4]).toBe(highlights[6]);
  });

  it('moves black and white endpoints and maintains a smooth monotone neutral ramp', () => {
    expect(render([0, 0, 0, 255], { blackPoint: 30 })[0]).toBeGreaterThan(0);
    expect(render([255, 255, 255, 255], { whitePoint: -30 })[0]).toBeLessThan(255);
    const ramp = Array.from({ length: 256 }, (_, i) => [i, i, i, 255]).flat();
    const result = render(ramp, { brightness: 10, contrast: 20, shadows: 15, highlights: -15 });
    for (let i = 4; i < result.length; i += 4) expect(result[i]).toBeGreaterThanOrEqual(result[i - 4]);
  });

  it('desaturates completely and applies opposite temperature/tint directions', () => {
    const grey = render([230, 75, 40, 255], { saturation: -100 });
    expect(grey[0]).toBe(grey[1]);
    expect(grey[1]).toBe(grey[2]);
    const warm = render([120, 120, 120, 255], { temperature: 100 });
    const cool = render([120, 120, 120, 255], { temperature: -100 });
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(cool[0]).toBeLessThan(cool[2]);
    const magenta = render([120, 120, 120, 255], { tint: 100 });
    expect(magenta[0]).toBeGreaterThan(magenta[1]);
    expect(magenta[2]).toBeGreaterThan(magenta[1]);
  });

  it.each(['monochrome', 'warm', 'cool', 'soft'])(
    'blends %s at 0, 50 and 100 percent on top of manual settings',
    (filter) => {
      const pixels = [210, 80, 40, 200];
      const manual = render(pixels, { brightness: 15 });
      const full = render(pixels, { brightness: 15, filter });
      expect(render(pixels, { brightness: 15, filter, intensity: 0 })).toEqual(manual);
      const half = render(pixels, { brightness: 15, filter, intensity: 50 });
      for (let i = 0; i < 3; i++) expect(Math.abs(half[i] - (manual[i] + full[i]) / 2)).toBeLessThanOrEqual(1);
    },
  );

  it.each([0, 10, 120, 245, 255])(
    'analyses uniform %i images deterministically with moderate finite settings',
    (level) => {
      const pixels = new Uint8ClampedArray(Array.from({ length: 100 }, () => [level, level, level, 255]).flat());
      expect(suggestPhotoLight(pixels)).toEqual(suggestPhotoLight(pixels));
      expect(
        Object.values(suggestPhotoLight(pixels)).every((value) => Number.isFinite(value) && Math.abs(value) <= 25),
      ).toBe(true);
    },
  );

  it('ignores fully transparent pixels in automatic analysis', () => {
    expect(suggestPhotoLight(new Uint8ClampedArray([255, 0, 255, 0]))).toEqual(
      suggestPhotoLight(new Uint8ClampedArray()),
    );
  });
});
