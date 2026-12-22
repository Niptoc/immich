import { Kysely, sql } from 'kysely';

// Photos edited before decisions were recorded (including automatic rotations) are marked as handled,
// so removing their edits later never brings an automatic rotation back.
export async function up(db: Kysely<any>): Promise<void> {
  await sql`INSERT INTO asset_metadata ("assetId", key, value)
    SELECT a.id, 'immich-photo-orientation',
      jsonb_build_object('version', 1, 'model', 'EfficientNetV2-Orientation-v2',
        'checksum', encode(a.checksum, 'hex'), 'outcome', 'edited')
    FROM asset a
    WHERE a.type = 'IMAGE' AND (a."isEdited" OR EXISTS (SELECT 1 FROM asset_edit e WHERE e."assetId" = a.id))
    ON CONFLICT ("assetId", key) DO NOTHING`.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`DELETE FROM asset_metadata WHERE key = 'immich-photo-orientation'`.execute(db);
}
