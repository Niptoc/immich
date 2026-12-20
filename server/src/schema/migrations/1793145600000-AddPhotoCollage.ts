import { Kysely, sql } from 'kysely';

export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE collage_theme (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), "ownerId" uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      builtin varchar, "revisionId" uuid NOT NULL, published boolean NOT NULL DEFAULT false,
      "deletedAt" timestamptz, "createdAt" timestamptz NOT NULL DEFAULT now(), CONSTRAINT "collage_theme_ownerId_builtin_uq" UNIQUE("ownerId", builtin)
    );
    CREATE TABLE collage_revision (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), "themeId" uuid NOT NULL REFERENCES collage_theme(id) ON DELETE CASCADE,
      definition jsonb NOT NULL, checksum varchar NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX "collage_revision_themeId_idx" ON collage_revision("themeId");
    CREATE TABLE collage_resource (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), "ownerId" uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE, "createdAt" timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX "collage_resource_ownerId_idx" ON collage_resource("ownerId");
    CREATE TABLE collage_rating (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      "themeId" uuid NOT NULL REFERENCES collage_theme(id) ON DELETE CASCADE, rating integer NOT NULL CHECK ((rating >= 0) AND (rating <= 5)), CONSTRAINT "collage_rating_userId_themeId_uq" UNIQUE("userId", "themeId")
    );
    CREATE INDEX "collage_rating_themeId_idx" ON collage_rating("themeId");
    CREATE TABLE collage_operation (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      "themeId" uuid NOT NULL, document jsonb NOT NULL, fingerprint varchar NOT NULL,
      status varchar NOT NULL CHECK(status IN ('pending','rendering','tagging','complete','cancelled','failed')),
      "assetId" uuid, error varchar, progress integer NOT NULL DEFAULT 0, "createdAt" timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX "collage_operation_userId_idx" ON collage_operation("userId");
    CREATE TABLE collage_usage (
      id uuid PRIMARY KEY DEFAULT uuid_generate_v4(), "userId" uuid NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
      "themeId" uuid NOT NULL REFERENCES collage_theme(id) ON DELETE CASCADE,
      "operationId" uuid NOT NULL CONSTRAINT "collage_usage_operationId_uq" UNIQUE REFERENCES collage_operation(id) ON DELETE CASCADE,
      "revisionId" uuid NOT NULL, "assetId" uuid NOT NULL, "wasPublic" boolean NOT NULL, "usedAt" timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX collage_usage_user_theme_idx ON collage_usage("userId", "themeId");
    CREATE INDEX collage_usage_week_idx ON collage_usage("usedAt", "themeId");
    CREATE INDEX "collage_usage_themeId_idx" ON collage_usage("themeId");
  `.execute(db);
}
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP TABLE collage_usage, collage_operation, collage_rating, collage_resource, collage_revision, collage_theme;`.execute(db);
}
