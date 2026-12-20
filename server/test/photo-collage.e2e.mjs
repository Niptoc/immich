/** Destructive setup is restricted to the isolated collage Docker database. */
import { collageFrames } from '@immich/sdk';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { open as openFile, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import postgres from 'postgres';
import sharp from 'sharp';

assert.equal(
  process.env.COLLAGE_TEST_INSTANCE,
  'isolated',
  'Set COLLAGE_TEST_INSTANCE=isolated only on the disposable test API.',
);
assert.equal(process.env.DB_HOSTNAME, 'collage-db', 'Never run against a user database.');
const base = 'http://localhost:2283/api',
  password = 'Collage-Test-Only-28Oct2026!';
const sql = postgres({ host: 'collage-db', user: 'postgres', password: 'collage-test-only', database: 'immich' });
const report = {};
async function call(token, path, method = 'GET', body, status) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  if (status) {
    assert.equal(response.status, status, `${method} ${path}: ${response.status}`);
    return response;
  }
  if (!response.ok) throw Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 350)}`);
  const text = await response.text();
  return text ? JSON.parse(text) : undefined;
}
async function login(email) {
  return call('', '/auth/login', 'POST', { email, password });
}
async function upload(token, index, format = 'jpeg', size = 1800) {
  const svg = Buffer.from(
    `<svg width="${size}" height="${Math.round((size * 2) / 3)}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="hsl(${index * 31},60%,45%)"/><path d="M0 0L${size} ${(size * 2) / 3}M${size} 0L0 ${(size * 2) / 3}" stroke="white" stroke-width="${size / 100}"/><text x="10%" y="50%" fill="white" font-size="${size / 12}">ORIGINAL ${index}</text></svg>`,
  );
  let pipeline = sharp(svg);
  if (index === 1) pipeline = pipeline.withMetadata({ orientation: 6 });
  const data = await (format === 'tiff' ? pipeline.tiff() : pipeline.jpeg({ quality: 95 })).toBuffer();
  const form = new FormData();
  form.set(
    'assetData',
    new Blob([data], { type: format === 'tiff' ? 'image/tiff' : 'image/jpeg' }),
    `original-${index}.${format === 'tiff' ? 'tif' : 'jpg'}`,
  );
  form.set('fileCreatedAt', new Date().toISOString());
  form.set('fileModifiedAt', new Date().toISOString());
  return (await call(token, '/assets', 'POST', form)).id;
}
async function make(token, item, ids) {
  const definition = structuredClone(item.definition);
  definition.width = 900;
  definition.height = 700;
  definition.marginMm = 10;
  definition.gapMm = 3;
  definition.frames = collageFrames(ids.length, 'grid', 900, 700);
  return {
    themeId: item.id,
    revisionId: item.revisionId,
    theme: definition,
    photos: ids.map((assetId, i) => ({
      frameId: definition.frames[i].id,
      assetId,
      zoom: 1,
      rotation: 0,
      positionX: 0.5,
      positionY: 0.5,
    })),
  };
}
async function start(token, document, id = randomUUID()) {
  return call(token, '/collages/operations', 'POST', { id, document, checkedCrops: true, acceptedWarnings: true });
}
async function save(token, document, id = randomUUID()) {
  await start(token, document, id);
  let op = await call(token, `/collages/operations/${id}/run`, 'POST');
  for (let i = 0; i < 50 && op.status !== 'complete'; i++) {
    await new Promise((r) => setTimeout(r, 200));
    op = await call(token, `/collages/operations/${id}`);
  }
  assert.equal(op.status, 'complete');
  return op;
}
async function open(token, assetIds) {
  return call(token, '/collages/open', 'POST', { assetIds });
}

try {
  let admin;
  try {
    admin = await login('collage-admin@example.test');
  } catch {
    await call('', '/auth/admin-sign-up', 'POST', {
      email: 'collage-admin@example.test',
      password,
      name: 'Collage test admin',
    });
    admin = await login('collage-admin@example.test');
  }
  async function user(email) {
    await call(admin.accessToken, '/admin/users', 'POST', {
      email,
      password,
      name: email,
      shouldChangePassword: false,
      notify: false,
    }).catch(() => {});
    return login(email);
  }
  const a = await user('collage-a@example.test'),
    b = await user('collage-b@example.test');
  if (process.argv.includes('--verify-restart')) {
    const previous = JSON.parse(await readFile('/tmp/collage-test-state.json', 'utf8'));
    const restored = await open(a.accessToken, previous.ids.slice(0, 6));
    assert(restored.themes.some((t) => t.id === previous.privateThemeId));
    await call(a.accessToken, `/collages/resources/${previous.resourceId}`, 'GET', undefined, 200);
    assert(restored.themes.find((t) => t.id === previous.privateThemeId).uses >= 1);
    console.log(JSON.stringify({ serverRestartPersistence: true }));
  } else {
    const ids = [];
    for (let i = 0; i < 11; i++)
      ids.push(await upload(a.accessToken, i, i === 2 ? 'tiff' : 'jpeg', i === 10 ? 96 : 1800));
    const adminAsset = await upload(admin.accessToken, 20),
      bAsset = await upload(b.accessToken, 21);
    await call(a.accessToken, '/collages/open', 'POST', { assetIds: ids }, 400);
    report.selectionLimit = true;
    await call(b.accessToken, `/collages/originals/${ids[0]}`, 'GET', undefined, 400);
    report.originalAccess = true;
    const catalog = await open(a.accessToken, ids.slice(0, 6));
    assert.equal(catalog.sources.length, 6);
    assert.equal(catalog.sources.find((s) => s.id === ids[1]).width, 1200);
    assert.equal(catalog.sources.find((s) => s.id === ids[1]).height, 1800);
    assert(catalog.sources.some((s) => s.name.endsWith('.tif')));
    report.originalOrientationAndTiff = true;
    const stock = catalog.themes.find((t) => t.definition.frames.length === 6),
      definition = structuredClone(stock.definition);
    definition.name = 'Private ' + randomUUID();
    const png = await sharp({ create: { width: 100, height: 100, channels: 3, background: '#c7d7ca' } })
      .png()
      .toBuffer();
    const resource = await call(a.accessToken, '/collages/resources', 'POST', {
      data: `data:image/png;base64,${png.toString('base64')}`,
    });
    definition.background.resourceId = resource.id;
    const privateTheme = await call(a.accessToken, '/collages/themes', 'POST', { definition });
    const bCatalog = await open(b.accessToken, [bAsset]);
    assert(!bCatalog.themes.some((t) => t.id === privateTheme.id));
    await call(b.accessToken, `/collages/themes/${privateTheme.id}/preview`, 'GET', undefined, 404);
    await call(b.accessToken, `/collages/resources/${resource.id}`, 'GET', undefined, 404);
    await call(a.accessToken, `/admin/collages/themes/${privateTheme.id}/publication`, 'PUT', { published: true }, 403);
    report.privateIsolationAndPublication = true;
    await call(a.accessToken, `/collages/themes/${privateTheme.id}/rating`, 'PUT', { rating: 5 });
    assert.equal((await open(a.accessToken, [ids[0]])).themes.find((t) => t.id === privateTheme.id).rating, 5);
    const revised = await call(a.accessToken, `/collages/themes/${privateTheme.id}`, 'PUT', {
      definition: { ...definition, name: definition.name + ' revised' },
      expectedRevision: privateTheme.revisionId,
    });
    await call(
      a.accessToken,
      `/collages/themes/${privateTheme.id}`,
      'PUT',
      { definition, expectedRevision: privateTheme.revisionId },
      409,
    );
    report.revisionConflict = true;
    const portable = await call(a.accessToken, `/collages/themes/${privateTheme.id}/export`);
    const imported = await call(b.accessToken, '/collages/themes/import', 'POST', portable);
    assert.equal(imported.published, false);
    assert.notEqual(imported.definition.background.resourceId, resource.id);
    report.portableResources = true;
    const doc = await make(a.accessToken, revised, ids.slice(0, 6));
    const op = await save(a.accessToken, doc);
    await call(a.accessToken, `/collages/operations/${op.id}/run`, 'POST');
    let asset = await call(a.accessToken, `/assets/${op.assetId}`);
    assert(asset.tags.some((t) => t.value === 'collage'));
    assert.equal(asset.ownerId, a.userId);
    assert(!(await call(a.accessToken, `/assets/${ids[0]}`)).tags.some((t) => t.value === 'collage'));
    const usage = await sql`select count(*)::int as n from collage_usage where "operationId"=${op.id}`;
    assert.equal(usage[0].n, 1);
    await call(b.accessToken, `/collages/operations/${op.id}`, 'GET', undefined, 404);
    await call(
      a.accessToken,
      '/collages/operations',
      'POST',
      {
        id: op.id,
        document: { ...doc, theme: { ...doc.theme, name: 'different' } },
        checkedCrops: true,
        acceptedWarnings: true,
      },
      409,
    );
    report.galleryTagIdempotency = true;
    const lowDoc = await make(a.accessToken, revised, [ids[10]]);
    await call(
      a.accessToken,
      '/collages/operations',
      'POST',
      { id: randomUUID(), document: lowDoc, checkedCrops: true, acceptedWarnings: false },
      400,
    );
    report.qualityWarning = true;
    const cancelled = await start(a.accessToken, doc);
    await call(a.accessToken, `/collages/operations/${cancelled.id}/cancel`, 'POST');
    assert.equal((await call(a.accessToken, `/collages/operations/${cancelled.id}/run`, 'POST')).status, 'cancelled');
    report.cancelPending = true;
    // Force a tag-write failure exclusively in this disposable database.
    await sql.unsafe(
      `CREATE OR REPLACE FUNCTION collage_test_fail_tag() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'collage test tag failure'; END $$; CREATE TRIGGER collage_test_fail_tag BEFORE INSERT ON tag_asset FOR EACH ROW EXECUTE FUNCTION collage_test_fail_tag();`,
    );
    let interrupted;
    try {
      interrupted = await start(a.accessToken, doc);
      await call(a.accessToken, `/collages/operations/${interrupted.id}/run`, 'POST', undefined, 500);
    } finally {
      await sql.unsafe(
        'DROP TRIGGER IF EXISTS collage_test_fail_tag ON tag_asset; DROP FUNCTION IF EXISTS collage_test_fail_tag();',
      );
    }
    const partial = await call(a.accessToken, `/collages/operations/${interrupted.id}`);
    assert(partial.assetId);
    assert.equal(partial.status, 'tagging');
    const resumed = await call(a.accessToken, `/collages/operations/${interrupted.id}/run`, 'POST');
    assert.equal(resumed.assetId, partial.assetId);
    assert.equal(resumed.status, 'complete');
    report.tagFailureRecovery = true;
    const concurrent = await start(a.accessToken, doc);
    await Promise.all([
      call(a.accessToken, `/collages/operations/${concurrent.id}/run`, 'POST'),
      call(a.accessToken, `/collages/operations/${concurrent.id}/run`, 'POST'),
    ]);
    assert.equal(
      (await sql`select count(*)::int as n from collage_usage where "operationId"=${concurrent.id}`)[0].n,
      1,
    );
    report.concurrentRetry = true;
    const publicThemes = [];
    for (let i = 0; i < 5; i++) {
      const shared = await call(admin.accessToken, '/collages/themes', 'POST', {
        definition: {
          ...definition,
          name: `Public ${i} ${randomUUID()}`,
          background: { color: '#eeeeee', fit: 'cover' },
        },
      });
      await call(admin.accessToken, `/admin/collages/themes/${shared.id}/publication`, 'PUT', { published: true });
      publicThemes.push(shared);
      await save(admin.accessToken, await make(admin.accessToken, shared, [adminAsset]));
    }
    const before = await open(b.accessToken, [bAsset]);
    assert.equal(before.themes.filter((t) => t.group === 'weekly').length, 3);
    await save(b.accessToken, await make(b.accessToken, publicThemes[0], [bAsset]));
    const refreshed = await open(a.accessToken, [ids[0]]);
    assert(Date.parse(refreshed.generatedAt) > Date.parse(before.generatedAt));
    assert.equal(refreshed.themes.filter((t) => t.group === 'weekly').length, 3);
    assert.equal(refreshed.themes.find((t) => t.id === publicThemes[0].id).weeklyUses, 2);
    report.rankingRefreshAndDeduplication = true;
    await sql`update collage_usage set "usedAt"=now()-interval '8 days' where "themeId"=${publicThemes[1].id}`;
    const weekly = await open(b.accessToken, [bAsset]);
    assert.equal(weekly.themes.find((t) => t.id === publicThemes[1].id).weeklyUses, 0);
    report.rollingWindow = true;
    const sharedBg = await call(admin.accessToken, '/collages/resources', 'POST', {
      data: `data:image/png;base64,${png.toString('base64')}`,
    });
    const decorated = await call(admin.accessToken, '/collages/themes', 'POST', {
      definition: {
        ...definition,
        name: 'Shared background ' + randomUUID(),
        background: { color: '#eeeeee', fit: 'cover', resourceId: sharedBg.id },
      },
    });
    await call(admin.accessToken, `/admin/collages/themes/${decorated.id}/publication`, 'PUT', { published: true });
    const copy = await call(b.accessToken, '/collages/themes', 'POST', { definition: decorated.definition });
    assert.notEqual(copy.definition.background.resourceId, sharedBg.id);
    await call(admin.accessToken, `/admin/collages/themes/${decorated.id}/publication`, 'PUT', { published: false });
    await call(b.accessToken, `/collages/resources/${sharedBg.id}`, 'GET', undefined, 404);
    await call(b.accessToken, `/collages/resources/${copy.definition.background.resourceId}`, 'GET', undefined, 200);
    report.detachedPrivateCopy = true;
    const q = await user('collage-quota@example.test'),
      qAsset = await upload(q.accessToken, 22),
      qCatalog = await open(q.accessToken, [qAsset]);
    await call(admin.accessToken, `/admin/users/${q.userId}`, 'PUT', { quotaSizeInBytes: 1 });
    const qOp = await start(q.accessToken, await make(q.accessToken, qCatalog.themes[0], [qAsset]));
    await call(q.accessToken, `/collages/operations/${qOp.id}/run`, 'POST', undefined, 400);
    await call(admin.accessToken, `/admin/users/${q.userId}`, 'PUT', { quotaSizeInBytes: null });
    assert.equal((await call(q.accessToken, `/collages/operations/${qOp.id}/run`, 'POST')).status, 'complete');
    report.quotaRecovery = true;
    await writeFile(
      '/tmp/collage-test-state.json',
      JSON.stringify({
        ids,
        privateThemeId: privateTheme.id,
        resourceId: resource.id,
        generatedAssetId: op.assetId,
        adminAsset,
        bAsset,
      }),
    );
    // A caller-controlled operation UUID must never select an existing upload path.
    const collisionId = randomUUID();
    const collisionPath = join(
      '/data/upload',
      a.userId,
      collisionId.slice(0, 2),
      collisionId.slice(2, 4),
      `${collisionId}.jpg`,
    );
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join('/data/upload', a.userId, collisionId.slice(0, 2), collisionId.slice(2, 4)), { recursive: true });
    const protectedBytes = Buffer.from('EXISTING ORIGINAL MUST NEVER BE OVERWRITTEN');
    await writeFile(collisionPath, protectedBytes, { flag: 'wx' });
    try {
      await call(a.accessToken, '/collages/operations', 'POST', {
        id: collisionId,
        document: doc,
        checkedCrops: true,
        acceptedWarnings: true,
      });
      await call(a.accessToken, `/collages/operations/${collisionId}/run`, 'POST');
      assert.deepEqual(await readFile(collisionPath), protectedBytes);
    } finally {
      await unlink(collisionPath);
    }
    report.originalPathCollisionPrevented = true;
    await call(admin.accessToken, `/admin/users/${q.userId}`, 'PUT', { quotaSizeInBytes: 1 });
    await call(
      q.accessToken,
      '/collages/resources',
      'POST',
      { data: `data:image/png;base64,${png.toString('base64')}` },
      400,
    );
    await call(
      q.accessToken,
      '/collages/themes',
      'POST',
      { definition: { ...definition, background: { color: '#ffffff', fit: 'cover' } } },
      400,
    );
    await call(admin.accessToken, `/admin/users/${q.userId}`, 'PUT', { quotaSizeInBytes: null });
    const budgetPath = join('/data/collage-themes', q.userId, '.budget-test');
    const fixture = await openFile(budgetPath, 'wx');
    try {
      await fixture.truncate(512 * 1024 * 1024);
      await fixture.close();
      await call(
        q.accessToken,
        '/collages/resources',
        'POST',
        { data: `data:image/png;base64,${png.toString('base64')}` },
        400,
      );
    } finally {
      await fixture.close().catch(() => {});
      await unlink(budgetPath);
    }
    report.cumulativeStorageBudget = true;
    console.log(JSON.stringify(report, null, 2));
  }
} catch (error) {
  console.error(String(error.stack || error).slice(0, 1200));
  process.exitCode = 1;
} finally {
  await sql.end();
}
