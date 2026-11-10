import { defaultPhotoAdjustments, PHOTO_ADJUSTMENT_KEYS } from '@immich/sdk';
import { AssetEditsCreateDto, AssetEditsCopyDto } from 'src/dtos/editing.dto.js';

describe('photo adjustment input', () => {
  const request = (settings = {}) => ({
    edits: [{ action: 'adjust', parameters: { ...defaultPhotoAdjustments(), ...settings } }],
  });
  it('accepts adjustments in both save modes and rejects duplicate actions', () => {
    expect(AssetEditsCreateDto.schema.safeParse(request()).success).toBe(true);
    expect(AssetEditsCopyDto.schema.safeParse(request()).success).toBe(true);
    expect(AssetEditsCreateDto.schema.safeParse({ edits: [...request().edits, ...request().edits] }).success).toBe(
      false,
    );
  });
  it.each(PHOTO_ADJUSTMENT_KEYS)('validates finite bounded %s values', (key) => {
    for (const value of [-100, 0, 100])
      expect(AssetEditsCreateDto.schema.safeParse(request({ [key]: value })).success).toBe(true);
    for (const value of [-101, 101, Infinity, NaN, '10'])
      expect(AssetEditsCreateDto.schema.safeParse(request({ [key]: value })).success).toBe(false);
  });
  it('rejects unsupported versions, filters, extra properties and invalid intensity', () => {
    for (const settings of [
      { version: 2 },
      { filter: 'unknown' },
      { intensity: -1 },
      { intensity: 101 },
      { intensity: NaN },
      { unknown: 1 },
    ]) {
      expect(AssetEditsCreateDto.schema.safeParse(request(settings)).success).toBe(false);
    }
  });
  it('continues to parse edits from existing clients', () => {
    expect(
      AssetEditsCreateDto.schema.safeParse({ edits: [{ action: 'rotate', parameters: { angle: 90 } }] }).success,
    ).toBe(true);
  });
});
