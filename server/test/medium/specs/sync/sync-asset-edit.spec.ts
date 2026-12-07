import { Kysely } from 'kysely';
import { AssetEditAction, MirrorAxis } from 'src/dtos/editing.dto.js';
import { SyncEntityType, SyncRequestType } from 'src/enum.js';
import { AssetEditRepository } from 'src/repositories/asset-edit.repository.js';
import { DB } from 'src/schema/index.js';
import { SyncTestContext } from 'test/medium.factory.js';
import { factory } from 'test/small.factory.js';
import { getKyselyDB } from 'test/utils.js';

let defaultDatabase: Kysely<DB>;

// eslint-disable-next-line unicorn/no-unnecessary-parameters
const setup = async (db?: Kysely<DB>) => {
  const ctx = new SyncTestContext(db || defaultDatabase);
  const { auth, user, session } = await ctx.newSyncAuthUser();
  return { auth, user, session, ctx };
};

beforeAll(async () => {
  defaultDatabase = await getKyselyDB();
});

describe(SyncRequestType.AssetEditsV1, () => {
  it.each([true, false])('skips fine edits without losing the checkpoint (trailing=%s)', async (trailing) => {
    const { auth, ctx } = await setup();
    const { asset } = await ctx.newAsset({ ownerId: auth.user.id });
    const repo = ctx.get(AssetEditRepository);
    const fine = { action: AssetEditAction.Straighten, parameters: { angle: 1.5 } } as const;
    const rotate = { action: AssetEditAction.Rotate, parameters: { angle: 90 } } as const;
    const [first, last] = trailing ? [rotate, fine] : [fine, rotate];
    await repo.replaceAll(asset.id, [first]);
    // UUIDv7 ordering within one INSERT is not sequence ordering. Insert in
    // separate milliseconds to exercise both checkpoint positions deterministically.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await defaultDatabase
      .insertInto('asset_edit')
      .values({ assetId: asset.id, sequence: 1, ...last })
      .execute();
    const stored = await repo.getAll(asset.id);
    const response = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    const edits = response.filter((row) => row.type === SyncEntityType.AssetEditV1);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ data: { action: 'rotate', parameters: { angle: 90 } } });
    expect(response.filter((row) => row.type === SyncEntityType.SyncAckV1)).toHaveLength(trailing ? 1 : 0);
    await ctx.syncAckAll(auth, response);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
    expect(await repo.getAll(asset.id)).toEqual(stored);
  });

  it('acknowledges an asset with only fine straightening and preserves it for the web', async () => {
    const { auth, ctx } = await setup();
    const { asset } = await ctx.newAsset({ ownerId: auth.user.id });
    const repo = ctx.get(AssetEditRepository);
    await repo.replaceAll(asset.id, [{ action: AssetEditAction.Straighten, parameters: { angle: -2.4 } }]);
    const stored = await repo.getAll(asset.id);
    const response = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    expect(response.some((row) => row.type === SyncEntityType.AssetEditV1)).toBe(false);
    expect(response).toEqual([
      expect.objectContaining({ type: SyncEntityType.SyncAckV1, ack: expect.stringMatching(/^AssetEditV1\|/) }),
      expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 }),
    ]);
    await ctx.syncAckAll(auth, response);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
    expect(await repo.getAll(asset.id)).toEqual(stored);
  });

  it('should detect and sync the first asset edit', async () => {
    const { auth, ctx } = await setup();
    const { asset } = await ctx.newAsset({ ownerId: auth.user.id });
    const assetEditRepo = ctx.get(AssetEditRepository);

    await assetEditRepo.replaceAll(asset.id, [
      {
        action: AssetEditAction.Crop,
        parameters: { x: 10, y: 20, width: 100, height: 200 },
      },
    ]);

    const response = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    expect(response).toEqual([
      {
        ack: expect.any(String),
        data: {
          id: expect.any(String),
          assetId: asset.id,
          action: AssetEditAction.Crop,
          parameters: { x: 10, y: 20, width: 100, height: 200 },
          sequence: 0,
        },
        type: SyncEntityType.AssetEditV1,
      },
      expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 }),
    ]);

    await ctx.syncAckAll(auth, response);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
  });

  it('should detect and sync multiple asset edits for the same asset', async () => {
    const { auth, ctx } = await setup();
    const { asset } = await ctx.newAsset({ ownerId: auth.user.id });
    const assetEditRepo = ctx.get(AssetEditRepository);

    await assetEditRepo.replaceAll(asset.id, [
      {
        action: AssetEditAction.Crop,
        parameters: { x: 10, y: 20, width: 100, height: 200 },
      },
      {
        action: AssetEditAction.Rotate,
        parameters: { angle: 90 },
      },
      {
        action: AssetEditAction.Mirror,
        parameters: { axis: MirrorAxis.Horizontal },
      },
    ]);

    const response = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    expect(response).toEqual(
      expect.arrayContaining([
        {
          ack: expect.any(String),
          data: {
            id: expect.any(String),
            assetId: asset.id,
            action: AssetEditAction.Crop,
            parameters: { x: 10, y: 20, width: 100, height: 200 },
            sequence: 0,
          },
          type: SyncEntityType.AssetEditV1,
        },
        {
          ack: expect.any(String),
          data: {
            id: expect.any(String),
            assetId: asset.id,
            action: AssetEditAction.Rotate,
            parameters: { angle: 90 },
            sequence: 1,
          },
          type: SyncEntityType.AssetEditV1,
        },
        {
          ack: expect.any(String),
          data: {
            id: expect.any(String),
            assetId: asset.id,
            action: AssetEditAction.Mirror,
            parameters: { axis: MirrorAxis.Horizontal },
            sequence: 2,
          },
          type: SyncEntityType.AssetEditV1,
        },
        expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 }),
      ]),
    );

    await ctx.syncAckAll(auth, response);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
  });

  it('should detect and sync updated edits', async () => {
    const { auth, ctx } = await setup();
    const { asset } = await ctx.newAsset({ ownerId: auth.user.id });
    const assetEditRepo = ctx.get(AssetEditRepository);

    // Create initial edit
    const edits = await assetEditRepo.replaceAll(asset.id, [
      {
        action: AssetEditAction.Crop,
        parameters: { x: 10, y: 20, width: 100, height: 200 },
      },
    ]);

    const response1 = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    await ctx.syncAckAll(auth, response1);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);

    // update the existing edit
    await ctx.database
      .updateTable('asset_edit')
      .set({
        parameters: { x: 50, y: 60, width: 150, height: 250 },
      })
      .where('id', '=', edits[0].id)
      .execute();

    const response2 = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    expect(response2).toEqual(
      expect.arrayContaining([
        {
          ack: expect.any(String),
          data: {
            id: expect.any(String),
            assetId: asset.id,
            action: AssetEditAction.Crop,
            parameters: { x: 50, y: 60, width: 150, height: 250 },
            sequence: 0,
          },
          type: SyncEntityType.AssetEditV1,
        },
        expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 }),
      ]),
    );

    await ctx.syncAckAll(auth, response2);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
  });

  it('should detect and sync deleted asset edits', async () => {
    const { auth, ctx } = await setup();
    const { asset } = await ctx.newAsset({ ownerId: auth.user.id });
    const assetEditRepo = ctx.get(AssetEditRepository);

    // Create initial edit
    const edits = await assetEditRepo.replaceAll(asset.id, [
      {
        action: AssetEditAction.Crop,
        parameters: { x: 10, y: 20, width: 100, height: 200 },
      },
    ]);

    const response1 = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    await ctx.syncAckAll(auth, response1);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);

    // Delete all edits
    await assetEditRepo.replaceAll(asset.id, []);

    const response2 = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    expect(response2).toEqual(
      expect.arrayContaining([
        {
          ack: expect.any(String),
          data: {
            editId: edits[0].id,
          },
          type: SyncEntityType.AssetEditDeleteV1,
        },
        expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 }),
      ]),
    );

    await ctx.syncAckAll(auth, response2);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
  });

  it('should only sync asset edits for own user', async () => {
    const { auth, ctx } = await setup();
    const { user: user2 } = await ctx.newUser();
    const { asset } = await ctx.newAsset({ ownerId: user2.id });
    const assetEditRepo = ctx.get(AssetEditRepository);
    const { session } = await ctx.newSession({ userId: user2.id });
    const auth2 = factory.auth({ session, user: user2 });

    await assetEditRepo.replaceAll(asset.id, [
      {
        action: AssetEditAction.Crop,
        parameters: { x: 10, y: 20, width: 100, height: 200 },
      },
    ]);

    // User 2 should see their own edit
    await expect(ctx.syncStream(auth2, [SyncRequestType.AssetEditsV1])).resolves.toEqual([
      expect.objectContaining({ type: SyncEntityType.AssetEditV1 }),
      expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 }),
    ]);

    // User 1 should not see user 2's edit
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
  });

  it('should sync edits for multiple assets', async () => {
    const { auth, ctx } = await setup();
    const { asset: asset1 } = await ctx.newAsset({ ownerId: auth.user.id });
    const { asset: asset2 } = await ctx.newAsset({ ownerId: auth.user.id });
    const assetEditRepo = ctx.get(AssetEditRepository);

    await assetEditRepo.replaceAll(asset1.id, [
      {
        action: AssetEditAction.Crop,
        parameters: { x: 10, y: 20, width: 100, height: 200 },
      },
    ]);

    await assetEditRepo.replaceAll(asset2.id, [
      {
        action: AssetEditAction.Rotate,
        parameters: { angle: 270 },
      },
    ]);

    const response = await ctx.syncStream(auth, [SyncRequestType.AssetEditsV1]);
    expect(response).toEqual(
      expect.arrayContaining([
        {
          ack: expect.any(String),
          data: {
            id: expect.any(String),
            assetId: asset1.id,
            action: AssetEditAction.Crop,
            parameters: { x: 10, y: 20, width: 100, height: 200 },
            sequence: 0,
          },
          type: SyncEntityType.AssetEditV1,
        },
        {
          ack: expect.any(String),
          data: {
            id: expect.any(String),
            assetId: asset2.id,
            action: AssetEditAction.Rotate,
            parameters: { angle: 270 },
            sequence: 0,
          },
          type: SyncEntityType.AssetEditV1,
        },
        expect.objectContaining({ type: SyncEntityType.SyncCompleteV1 }),
      ]),
    );

    await ctx.syncAckAll(auth, response);
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
  });

  it('should not sync edits for partner assets', async () => {
    const { auth, ctx } = await setup();
    const { user: partner } = await ctx.newUser();
    await ctx.newPartner({ sharedById: partner.id, sharedWithId: auth.user.id });
    const { asset } = await ctx.newAsset({ ownerId: partner.id });
    const assetEditRepo = ctx.get(AssetEditRepository);

    await assetEditRepo.replaceAll(asset.id, [
      {
        action: AssetEditAction.Crop,
        parameters: { x: 10, y: 20, width: 100, height: 200 },
      },
    ]);

    // Should not see partner's asset edits in own sync
    await ctx.assertSyncIsComplete(auth, [SyncRequestType.AssetEditsV1]);
  });
});
