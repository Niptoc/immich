import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectKysely } from 'nestjs-kysely';
import type { Kysely } from 'kysely';
import { columns } from 'src/database.js';
import { DummyValue, GenerateSql } from 'src/decorators.js';
import { AssetEditAction, AssetEditActionItem, AssetEditActionItemResponseDto } from 'src/dtos/editing.dto.js';
import { DB } from 'src/schema/index.js';

@Injectable()
export class AssetEditRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  @GenerateSql({ params: [DummyValue.UUID] })
  replaceAll(
    assetId: string,
    edits: AssetEditActionItem[],
    options?: { preserveFineEdits?: boolean; preserveAdjustments?: boolean },
  ): Promise<AssetEditActionItemResponseDto[]> {
    return this.db.transaction().execute(async (trx) => {
      // Serialize manual edits with workflow orientation decisions made after inference.
      await trx.selectFrom('asset').select('id').where('id', '=', assetId).forUpdate().executeTakeFirst();
      if (options?.preserveAdjustments) {
        const adjusted = await trx
          .selectFrom('asset_edit')
          .select('id')
          .where('assetId', '=', assetId)
          .where('action', '=', AssetEditAction.Adjust)
          .executeTakeFirst();
        if (adjusted)
          throw new BadRequestException(
            'This photo contains light or colour adjustments. Use the web editor to preserve them.',
          );
      }
      if (options?.preserveFineEdits) {
        const fine = await trx
          .selectFrom('asset_edit')
          .select('id')
          .where('assetId', '=', assetId)
          .where('action', '=', AssetEditAction.Straighten)
          .executeTakeFirst();
        if (fine)
          throw new BadRequestException('This photo contains fine straightening. Use the web editor to preserve it.');
      }
      await trx.deleteFrom('asset_edit').where('assetId', '=', assetId).execute();

      if (edits.length > 0) {
        return trx
          .insertInto('asset_edit')
          .values(edits.map((edit, i) => ({ assetId, sequence: i, ...edit })))
          .returning(['id', 'action', 'parameters'])
          .execute();
      }

      return [];
    });
  }

  async createIfUnedited(assetId: string, ownerId: string, edit: AssetEditActionItem): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const asset = await trx
        .selectFrom('asset')
        .select(['id', 'isEdited', 'deletedAt', 'isOffline'])
        .where('id', '=', assetId)
        .where('ownerId', '=', ownerId)
        .forUpdate()
        .executeTakeFirst();
      if (!asset || asset.isEdited || asset.deletedAt || asset.isOffline) {
        return false;
      }
      const existing = await trx
        .selectFrom('asset_edit')
        .select('id')
        .where('assetId', '=', assetId)
        .executeTakeFirst();
      if (existing) {
        return false;
      }
      await trx
        .insertInto('asset_edit')
        .values({ assetId, sequence: 0, ...edit })
        .execute();
      return true;
    });
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getAll(assetId: string): Promise<AssetEditActionItemResponseDto[]> {
    return this.db
      .selectFrom('asset_edit')
      .select(['id', 'action', 'parameters'])
      .where('assetId', '=', assetId)
      .orderBy('sequence', 'asc')
      .execute();
  }

  @GenerateSql({ params: [DummyValue.UUID] })
  getWithSyncInfo(assetId: string) {
    return this.db
      .selectFrom('asset_edit')
      .select(columns.syncAssetEdit)
      .where('assetId', '=', assetId)
      .orderBy('sequence', 'asc')
      .execute();
  }
}
