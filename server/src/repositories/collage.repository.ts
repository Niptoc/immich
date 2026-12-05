import { Injectable } from '@nestjs/common';
import { Insertable, Kysely, Selectable, sql } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import type { CollageTheme } from '@immich/sdk';
import { DB } from 'src/schema/index.js';
import { CollageOperationTable, CollageThemeTable } from 'src/schema/tables/collage.table.js';

@Injectable()
export class CollageRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}
  async accessible(userId: string) {
    return this.db
      .selectFrom('collage_theme as t')
      .innerJoin('collage_revision as r', 'r.id', 't.revisionId')
      .select(['t.id', 't.ownerId', 't.revisionId', 't.published', 't.builtin', 'r.definition', 'r.checksum'])
      .where('t.deletedAt', 'is', null)
      .where((eb) => eb.or([eb('t.ownerId', '=', userId), eb('t.published', '=', true)]))
      .execute();
  }
  /** Built-in keys ever seeded for this owner, deleted themes included, so a deletion stays final. */
  async builtinKeys(ownerId: string) {
    const rows = await this.db
      .selectFrom('collage_theme')
      .select('builtin')
      .where('ownerId', '=', ownerId)
      .where('builtin', 'is not', null)
      .execute();
    return new Set(rows.map((row) => row.builtin!));
  }
  async get(id: string, userId: string) {
    const themes = await this.accessible(userId);
    return themes.find((t) => t.id === id);
  }
  revision(id: string, themeId: string) {
    return this.db
      .selectFrom('collage_revision')
      .selectAll()
      .where('id', '=', id)
      .where('themeId', '=', themeId)
      .executeTakeFirst();
  }
  async save(theme: Insertable<CollageThemeTable>, definition: CollageTheme, checksum: string, expected?: string) {
    return this.db.transaction().execute(async (tx) => {
      if (expected) {
        const updated = await tx
          .updateTable('collage_theme')
          .set({ revisionId: theme.revisionId })
          .where('id', '=', theme.id!)
          .where('ownerId', '=', theme.ownerId)
          .where('revisionId', '=', expected)
          .where('deletedAt', 'is', null)
          .returning('id')
          .executeTakeFirst();
        if (!updated) return false;
      } else {
        const created = await tx
          .insertInto('collage_theme')
          .values(theme)
          .onConflict((oc) => oc.doNothing())
          .returning('id')
          .executeTakeFirst();
        if (!created) return false;
      }
      await tx
        .insertInto('collage_revision')
        .values({ id: theme.revisionId, themeId: theme.id!, definition, checksum })
        .execute();
      return true;
    });
  }
  publish(id: string, published: boolean) {
    return this.db.updateTable('collage_theme').set({ published }).where('id', '=', id).execute();
  }
  remove(id: string) {
    return this.db
      .updateTable('collage_theme')
      .set({ deletedAt: new Date(), published: false })
      .where('id', '=', id)
      .execute();
  }
  rating(userId: string, themeId: string, rating: number) {
    return this.db
      .insertInto('collage_rating')
      .values({ userId, themeId, rating })
      .onConflict((oc) => oc.columns(['userId', 'themeId']).doUpdateSet({ rating }))
      .execute();
  }
  ratings(userId: string) {
    return this.db.selectFrom('collage_rating').select(['themeId', 'rating']).where('userId', '=', userId).execute();
  }
  uses(userId: string, start: Date, end: Date) {
    return this.db
      .selectFrom('collage_usage')
      .select(['themeId'])
      .select(sql<number>`count(*) filter (where "userId" = ${userId})`.as('uses'))
      .select(
        sql<number>`count(*) filter (where "wasPublic" and "usedAt" >= ${start} and "usedAt" < ${end})`.as(
          'weeklyUses',
        ),
      )
      .select(sql<Date | null>`max("usedAt") filter (where "userId" = ${userId})`.as('lastUsed'))
      .select(
        sql<Date | null>`max("usedAt") filter (where "wasPublic" and "usedAt" >= ${start} and "usedAt" < ${end})`.as(
          'weeklyLastUsed',
        ),
      )
      .groupBy('themeId')
      .execute();
  }
  resource(id: string) {
    return this.db.selectFrom('collage_resource').selectAll().where('id', '=', id).executeTakeFirst();
  }
  addResource(
    id: string,
    ownerId: string | null,
    name = 'Fond personnel',
    category = 'personal',
    builtin: string | null = null,
    sourceId: string | null = null,
  ) {
    return this.db.insertInto('collage_resource').values({ id, ownerId, name, category, builtin, sourceId }).execute();
  }
  allResources() {
    return this.db.selectFrom('collage_resource').selectAll().execute();
  }
  resources(ownerId: string) {
    return this.db
      .selectFrom('collage_resource')
      .selectAll()
      .where((eb) => eb.or([eb('ownerId', '=', ownerId), eb('ownerId', 'is', null)]))
      .orderBy('createdAt')
      .execute();
  }
  sharedCopy(sourceId: string) {
    return this.db
      .selectFrom('collage_resource')
      .selectAll()
      .where('sourceId', '=', sourceId)
      .where('ownerId', 'is', null)
      .executeTakeFirst();
  }
  renameResource(id: string, ownerId: string, name: string) {
    return this.db
      .updateTable('collage_resource')
      .set({ name })
      .where('id', '=', id)
      .where('ownerId', '=', ownerId)
      .execute();
  }
  async resourceIsUsed(id: string) {
    const result = await sql<{ used: boolean }>`select exists(
      select 1 from collage_revision r join collage_theme t on t.id = r."themeId"
      where t."deletedAt" is null and r.definition->'background'->>'resourceId' = ${id}
      union all select 1 from collage_operation o where o.status not in ('complete','cancelled')
      and o.document->'theme'->'background'->>'resourceId' = ${id}
    ) as used`.execute(this.db);
    return result.rows[0].used;
  }
  removeResource(id: string, ownerId: string) {
    return this.db.deleteFrom('collage_resource').where('id', '=', id).where('ownerId', '=', ownerId).execute();
  }
  async cleanupState(ownerId: string) {
    const revisions = await this.db
      .selectFrom('collage_revision as r')
      .innerJoin('collage_theme as t', 't.id', 'r.themeId')
      .select(['r.id', 'r.definition', 't.deletedAt', 't.revisionId as currentRevisionId'])
      .where('t.ownerId', '=', ownerId)
      .execute();
    const operations = await this.db
      .selectFrom('collage_operation')
      .select(['id', 'document', 'status'])
      .where('userId', '=', ownerId)
      .execute();
    return { revisions, operations };
  }
  operation(id: string, userId: string) {
    return this.db
      .selectFrom('collage_operation')
      .selectAll()
      .where('id', '=', id)
      .where('userId', '=', userId)
      .executeTakeFirst();
  }
  async createOperation(value: Insertable<CollageOperationTable>) {
    await this.db
      .insertInto('collage_operation')
      .values(value)
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
  updateOperation(id: string, value: { status?: string; assetId?: string; error?: string | null; progress?: number }) {
    return this.db
      .updateTable('collage_operation')
      .set(value)
      .where('id', '=', id)
      .where('status', 'not in', ['complete', 'cancelled'])
      .execute();
  }
  cancel(id: string, userId: string) {
    return this.db
      .updateTable('collage_operation')
      .set({ status: 'cancelled' })
      .where('id', '=', id)
      .where('userId', '=', userId)
      .where('status', 'in', ['pending', 'rendering', 'failed'])
      .where('assetId', 'is', null)
      .returning('id')
      .executeTakeFirst();
  }
  beginImport(id: string) {
    return this.db
      .updateTable('collage_operation')
      .set({ status: 'tagging', progress: 85, error: null })
      .where('id', '=', id)
      .where('status', 'not in', ['cancelled', 'complete'])
      .returning('id')
      .executeTakeFirst();
  }
  async finalize(op: Selectable<CollageOperationTable>, assetId: string, wasPublic: boolean) {
    await this.db.transaction().execute(async (tx) => {
      await tx
        .insertInto('collage_usage')
        .values({
          operationId: op.id,
          userId: op.userId,
          themeId: op.themeId,
          revisionId: op.document.revisionId,
          assetId,
          wasPublic,
        })
        .onConflict((oc) => oc.column('operationId').doNothing())
        .execute();
      await tx
        .updateTable('collage_operation')
        .set({ status: 'complete', progress: 100, assetId, error: null })
        .where('id', '=', op.id)
        .execute();
    });
  }
  async locked<T>(id: string, run: () => Promise<T>) {
    return this.db.connection().execute(async (connection) => {
      const lock = await sql<{
        locked: boolean;
      }>`select pg_try_advisory_lock(hashtextextended(${`collage:${id}`}, 0)) as locked`.execute(connection);
      if (!lock.rows[0].locked) return;
      try {
        return await run();
      } finally {
        await sql`select pg_advisory_unlock(hashtextextended(${`collage:${id}`}, 0))`.execute(connection);
      }
    });
  }
}
