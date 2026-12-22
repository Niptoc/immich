/** Run only on a disposable instance: creates accounts, workflows and photos. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import postgres from 'postgres';
import sharp from 'sharp';

assert.equal(process.env.ORIENTATION_TEST_INSTANCE, 'isolated');
assert.equal(process.env.DB_HOSTNAME, 'orientation-db');
const base = 'http://localhost:2283/api';
const password = 'Orientation-Fixture-Only-2026!';
const sql = postgres({
  host: 'orientation-db',
  user: 'postgres',
  password: 'orientation-test-only',
  database: 'immich',
});
const report = {};
async function api(token, path, method = 'GET', body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error(`${method} ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
  const text = await response.text();
  return text ? JSON.parse(text) : undefined;
}
async function waitFor(check, label) {
  for (let i = 0; i < 160; i++) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw Error(`Timeout: ${label}`);
}
const sha = (data) => createHash('sha256').update(data).digest('hex');
try {
  await api('', '/auth/admin-sign-up', 'POST', {
    email: 'orientation@example.test',
    password,
    name: 'Orientation fixture',
  });
  const { accessToken: token } = await api('', '/auth/login', 'POST', { email: 'orientation@example.test', password });
  const config = await api(token, '/system-config');
  config.machineLearning.urls = ['http://orientation-ml:3003'];
  config.machineLearning.clip.enabled = false;
  config.machineLearning.facialRecognition.enabled = false;
  config.machineLearning.ocr.enabled = false;
  await api(token, '/system-config', 'PUT', config);
  // Plugins finish loading shortly after the server answers its first request.
  await waitFor(
    async () =>
      (await api(token, '/plugins/methods')).some((method) => method.key === 'immich-plugin-core#assetAutoOrient'),
    'plugin methods',
  );
  const templates = await api(token, '/plugins/templates');
  assert(templates.some((template) => template.key === 'immich-plugin-core#auto-orient-photos'));
  report.workflowCatalog = true;
  const method = 'immich-plugin-core#assetAutoOrient';
  const workflow = await api(token, '/workflows', 'POST', {
    name: 'Orientation fixture',
    enabled: true,
    logging: true,
    trigger: 'AssetMetadataExtraction',
    steps: [{ method, enabled: true, config: { minConfidence: 0.9, minMargin: 0.5, dryRun: false } }],
  });
  async function updateStep(dryRun) {
    await api(token, `/workflows/${workflow.id}`, 'PUT', {
      steps: [{ method, enabled: true, config: { minConfidence: 0.9, minMargin: 0.5, dryRun } }],
    });
  }
  async function upload(data) {
    const form = new FormData();
    form.set('assetData', new Blob([data], { type: 'image/png' }), `${randomUUID()}.png`);
    form.set('fileCreatedAt', new Date().toISOString());
    form.set('fileModifiedAt', new Date().toISOString());
    const { id } = await api(token, '/assets', 'POST', form);
    return id;
  }
  async function completed(id, previous = 0) {
    return waitFor(async () => {
      const logs = await api(token, `/workflows/${workflow.id}/logs?limit=100`);
      const entries = logs.filter((log) => log.triggerDataId === id);
      assert(!entries.some((log) => log.result === 'error'), `Workflow failed for ${id}`);
      return entries.filter((log) => log.result === 'completed').length > previous;
    }, `workflow ${id}`);
  }
  const sample = await readFile('/fixtures/astronaut.png');
  const rotatedIds = [];
  for (const clockwise of [0, 90, 180, 270]) {
    const bytes = await sharp(sample).rotate(clockwise).png().toBuffer();
    const id = await upload(bytes);
    await completed(id);
    const { edits } = await api(token, `/assets/${id}/edits`);
    if (clockwise === 0) assert.equal(edits.length, 0);
    else {
      assert.deepEqual(
        edits.map(({ action, parameters }) => ({ action, parameters })),
        [{ action: 'rotate', parameters: { angle: (360 - clockwise) % 360 } }],
      );
      rotatedIds.push(id);
      await waitFor(
        async () => (await sql`SELECT id FROM asset_file WHERE "assetId"=${id} AND "isEdited"=true`).length > 0,
        'edited thumbnails',
      );
    }
    const [row] = await sql`SELECT "originalPath" FROM asset WHERE id=${id}`;
    assert.equal(sha(await readFile(row.originalPath)), sha(bytes));
  }
  report.quarterTurnsAndUpright = true;
  report.originalsPreservedAndThumbnailsRegenerated = true;
  const again = rotatedIds[0];
  const before = await api(token, `/assets/${again}/edits`);
  const previousLogs = (await api(token, `/workflows/${workflow.id}/logs?limit=100`)).filter(
    (log) => log.triggerDataId === again && log.result === 'completed',
  ).length;
  await api(token, '/assets/jobs', 'POST', { assetIds: [again], name: 'refresh-metadata' });
  await completed(again, previousLogs);
  assert.deepEqual(await api(token, `/assets/${again}/edits`), before);
  report.idempotentRetry = true;
  // The user undoes the automatic rotation: a later metadata refresh must not bring it back.
  await api(token, `/assets/${again}/edits`, 'DELETE');
  const undoneLogs = (await api(token, `/workflows/${workflow.id}/logs?limit=100`)).filter(
    (log) => log.triggerDataId === again && log.result === 'completed',
  ).length;
  await api(token, '/assets/jobs', 'POST', { assetIds: [again], name: 'refresh-metadata' });
  await completed(again, undoneLogs);
  assert.equal((await api(token, `/assets/${again}/edits`)).edits.length, 0);
  const [record] =
    await sql`SELECT value FROM asset_metadata WHERE "assetId"=${again} AND key='immich-photo-orientation'`;
  assert.equal(record?.value.outcome, 'rotated');
  report.undoneRotationKept = true;

  await updateStep(true);
  const simulation = await upload(await sharp(sample).resize(500, 500).rotate(90).png().toBuffer());
  await completed(simulation);
  assert.equal((await api(token, `/assets/${simulation}/edits`)).edits.length, 0);
  report.simulation = true;
  await updateStep(false);
  const blank = await upload(
    await sharp({ create: { width: 500, height: 300, channels: 3, background: 'white' } })
      .png()
      .toBuffer(),
  );
  await completed(blank);
  assert.equal((await api(token, `/assets/${blank}/edits`)).edits.length, 0);
  report.ambiguousSkipped = true;
  console.log(JSON.stringify(report, null, 2));
} finally {
  await sql.end();
}
