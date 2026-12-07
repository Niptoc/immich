/** Only for the disposable Docker instance. Never run against a user library. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import postgres from 'postgres';
import sharp from 'sharp';

assert.equal(process.env.ORIENTATION_TEST_INSTANCE, 'isolated');
assert.equal(process.env.DB_HOSTNAME, 'orientation-db');
const sql = postgres({
  host: 'orientation-db',
  user: 'postgres',
  password: 'orientation-test-only',
  database: 'immich',
});
const base = 'http://localhost:2283/api';
const sha = (data) => createHash('sha256').update(data).digest('hex');
let token;
async function api(path, method = 'GET', body, status = 200) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, status, `${method} ${path}: ${await response.clone().text()}`);
  return response;
}
async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw Error('Timed out waiting for fixture processing');
}
try {
  const credentials = { email: 'mobile-sync@example.test', password: 'Mobile-Sync-Fixture-Only-2026!' };
  let login = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  });
  if (login.status !== 201) {
    await api('/auth/admin-sign-up', 'POST', { ...credentials, name: 'Mobile sync fixture' }, 201);
    login = await api('/auth/login', 'POST', credentials, 201);
  }
  token = (await login.json()).accessToken;
  const config = await (await api('/system-config')).json();
  config.machineLearning.enabled = false;
  await api('/system-config', 'PUT', config);
  const fresh = { email: `mobile-${randomUUID()}@example.test`, password: credentials.password };
  await api(
    '/admin/users',
    'POST',
    { ...fresh, name: 'Mobile fixture', shouldChangePassword: false, notify: false },
    201,
  );
  token = (await (await api('/auth/login', 'POST', fresh, 201)).json()).accessToken;
  const source = await readFile('/fixtures/astronaut.png');
  async function upload(size) {
    const bytes = await sharp(source).resize(size).png().toBuffer();
    const form = new FormData();
    form.set('assetData', new Blob([bytes], { type: 'image/png' }), `${randomUUID()}.png`);
    form.set('fileCreatedAt', new Date().toISOString());
    form.set('fileModifiedAt', new Date().toISOString());
    const result = await (await api('/assets', 'POST', form, 201)).json();
    await waitFor(async () => {
      const [row] = await sql`SELECT "exifImageWidth" FROM asset_exif WHERE "assetId"=${result.id}`;
      return row?.exifImageWidth;
    });
    return { id: result.id, bytes };
  }
  const fineOnly = await upload(500),
    mixed = await upload(450),
    ordinary = await upload(400);
  const fine = { action: 'straighten', parameters: { angle: 1.5 } },
    rotate = { action: 'rotate', parameters: { angle: 90 } };
  for (const [asset, edits] of [
    [fineOnly, [fine]],
    [mixed, [rotate, fine]],
    [ordinary, [rotate]],
  ]) {
    await api(`/assets/${asset.id}/edits`, 'PUT', { edits, supportsStraighten: true });
    await waitFor(
      async () => (await sql`SELECT id FROM asset_file WHERE "assetId"=${asset.id} AND "isEdited"=true`).length,
    );
  }
  const before = await sql`SELECT id,"assetId",action,parameters,sequence FROM asset_edit ORDER BY id`;
  const stream = await (await api('/sync/stream', 'POST', { types: ['AssetEditsV1'] })).text();
  const lines = stream
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert(lines.some((row) => row.type === 'SyncCompleteV1'));
  const edits = lines.filter((row) => row.type === 'AssetEditV1');
  assert.equal(edits.length, 2);
  assert(edits.every((row) => ['crop', 'rotate', 'mirror'].includes(row.data.action)));
  assert.equal(
    edits.some((row) => row.data.assetId === fineOnly.id),
    false,
  );
  assert.deepEqual(await sql`SELECT id,"assetId",action,parameters,sequence FROM asset_edit ORDER BY id`, before);
  await writeFile('/results/sync.jsonl', stream);
  await api('/sync/ack', 'POST', { acks: lines.map((row) => row.ack) }, 204);
  const next = await (await api('/sync/stream', 'POST', { types: ['AssetEditsV1'] })).text();
  assert.deepEqual(
    next
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).type),
    ['SyncCompleteV1'],
  );
  // A legacy editor cannot silently discard an opaque fine edit.
  await api(`/assets/${fineOnly.id}/edits`, 'PUT', { edits: [rotate] }, 400);
  assert.equal((await (await api(`/assets/${fineOnly.id}/edits`)).json()).edits[0].action, 'straighten');
  // A capable web editor can deliberately remove it while retaining another edit.
  await api(`/assets/${mixed.id}/edits`, 'PUT', { edits: [rotate], supportsStraighten: true });
  assert.deepEqual(
    (await (await api(`/assets/${mixed.id}/edits`)).json()).edits.map((edit) => edit.action),
    ['rotate'],
  );
  // Normal edits from a legacy client keep working.
  await api(`/assets/${ordinary.id}/edits`, 'PUT', { edits: [{ action: 'rotate', parameters: { angle: 180 } }] });
  const preview = await api(`/assets/${fineOnly.id}/thumbnail?size=preview&edited=true`);
  assert((await preview.arrayBuffer()).byteLength > 100);
  for (const asset of [fineOnly, mixed, ordinary]) {
    const [row] = await sql`SELECT "originalPath" FROM asset WHERE id=${asset.id}`;
    assert.equal(sha(await readFile(row.originalPath)), sha(asset.bytes));
  }
  console.log(
    JSON.stringify(
      {
        legacyStreamCompatible: true,
        checkpointAdvances: true,
        fineEditsPreserved: true,
        legacyOverwriteBlocked: true,
        webCanRemoveFineEdit: true,
        ordinaryMobileEditsWork: true,
        editedPreviewAvailable: true,
        originalsUnchanged: true,
      },
      null,
      2,
    ),
  );
} finally {
  await sql.end();
}
