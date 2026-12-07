import { describe, expect, it } from 'vitest';
import { collageSelectionError } from './selection';

describe('collage selection', () => {
  const photos = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: String(i), isImage: true, isTrashed: false, isOffline: false }));
  it('accepts 1 and 10 photos and rejects 11 before loading any editor', () => {
    expect(collageSelectionError(photos(1))).toBeUndefined();
    expect(collageSelectionError(photos(10))).toBeUndefined();
    expect(collageSelectionError(photos(11))).toBe('limit');
  });
  it('explains unavailable sources instead of silently filtering', () => {
    expect(collageSelectionError([])).toBe('invalid');
    expect(collageSelectionError([{ ...photos(1)[0], isImage: false }])).toBe('invalid');
    expect(collageSelectionError([{ ...photos(1)[0], isTrashed: true }])).toBe('invalid');
    expect(collageSelectionError([{ ...photos(1)[0], isOffline: true }])).toBe('invalid');
  });
});
