import { Kysely, sql } from 'kysely';
export async function up(db: Kysely<any>): Promise<void> {
  await sql`ALTER TABLE collage_resource ALTER COLUMN "ownerId" DROP NOT NULL;
    ALTER TABLE collage_resource ADD COLUMN name varchar NOT NULL DEFAULT 'Fond personnel',
      ADD COLUMN category varchar NOT NULL DEFAULT 'personal', ADD COLUMN builtin varchar,
      ADD COLUMN "sourceId" uuid,
      ADD CONSTRAINT collage_resource_builtin_uq UNIQUE (builtin),
      ADD CONSTRAINT "collage_resource_sourceId_uq" UNIQUE ("sourceId");
    CREATE INDEX collage_revision_background_idx ON collage_revision ((definition->'background'->>'resourceId'));
    CREATE INDEX collage_operation_background_idx ON collage_operation ((document->'theme'->'background'->>'resourceId'));`.execute(
    db,
  );
}
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX collage_operation_background_idx; DROP INDEX collage_revision_background_idx;
    DELETE FROM collage_resource WHERE "ownerId" IS NULL;
    ALTER TABLE collage_resource DROP COLUMN "sourceId", DROP COLUMN builtin, DROP COLUMN category, DROP COLUMN name;
    ALTER TABLE collage_resource ALTER COLUMN "ownerId" SET NOT NULL;`.execute(db);
}
