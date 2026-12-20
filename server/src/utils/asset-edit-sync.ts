import { AssetEditAction } from 'src/dtos/editing.dto.js';
import type { SyncAssetEditV1 } from 'src/dtos/sync.dto.js';

/** V1 mobile clients cannot decode new edit actions. Keep the stored edits intact. */
const syncAssetEditV1Actions = new Set<AssetEditAction>([
  AssetEditAction.Crop,
  AssetEditAction.Rotate,
  AssetEditAction.Mirror,
]);

export const isSyncAssetEditV1 = <T extends { action: AssetEditAction }>(edit: T): edit is T & SyncAssetEditV1 =>
  syncAssetEditV1Actions.has(edit.action);
