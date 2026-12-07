import { AssetEditAction } from 'src/dtos/editing.dto.js';
import { SyncAssetEditV1 } from 'src/dtos/sync.dto.js';
import { isSyncAssetEditV1 } from 'src/utils/asset-edit-sync.js';

describe('V1 edit compatibility', () => {
  it.each([AssetEditAction.Crop, AssetEditAction.Rotate, AssetEditAction.Mirror])(
    'keeps %s edits unchanged',
    (action) => {
      const edit = { action, parameters: { angle: 90 }, id: 'id', assetId: 'asset', sequence: 2 };
      expect([edit].filter(isSyncAssetEditV1)).toEqual([edit]);
      expect([edit].filter(isSyncAssetEditV1)[0]).toBe(edit);
    },
  );

  it.each([AssetEditAction.Straighten, AssetEditAction.Adjust])(
    'does not expose or remove the stored %s edit',
    (action) => {
      const fine = {
        action,
        parameters: { angle: 1.5 },
        id: 'id',
        assetId: 'asset',
        sequence: 1,
      };
      const stored = structuredClone(fine);
      expect([fine].filter(isSyncAssetEditV1)).toEqual([]);
      expect(fine).toEqual(stored);
    },
  );

  it('keeps the versioned schema restricted to the original three action names', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000001',
      assetId: '00000000-0000-4000-8000-000000000002',
      parameters: {},
      sequence: 0,
    };
    expect(SyncAssetEditV1.schema.safeParse({ ...base, action: 'straighten' }).success).toBe(false);
    expect(SyncAssetEditV1.schema.safeParse({ ...base, action: 'adjust' }).success).toBe(false);
    expect(SyncAssetEditV1.schema.safeParse({ ...base, action: 'rotate' }).success).toBe(true);
  });
});
