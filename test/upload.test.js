const test = require('node:test'), assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'up-'));
const sharp = require('sharp'), start = require('../server');

test('uploads: validation, races, permissions, thumbnail', async t => {
  const server = await start(0); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://localhost:${server.address().port}/api/uploads/`;
  const req = (url, method, body, who = 'asha-demo', headers = {}) =>
    fetch(base + url, { method, body, headers: { authorization: 'Bearer ' + who, ...headers } });
  const init = (id, buf, type = 'image/png', who) => req(id, 'POST', JSON.stringify({ name: 'a', size: buf.length, type }), who);
  const png = await sharp({ create: { width: 500, height: 400, channels: 3, background: 'green' } }).png().toBuffer();
  const id = crypto.randomUUID();

  assert.equal((await init(id, png, 'image/png', 'guest-demo')).status, 403);
  assert.equal((await init(id, png, 'text/html')).status, 415);
  assert.equal((await init(id, png)).status, 200);
  assert.equal((await req(id + '/complete', 'POST')).status, 409);
  const race = await Promise.all([0, 1].map(() => req(id + '/chunk?offset=0', 'PUT', png)));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal((await req(id + '/complete', 'POST')).status, 200);
  assert.equal((await req(id + '/complete', 'POST')).status, 200);
  const thumb = Buffer.from(await (await req(id + '/thumb', 'GET')).arrayBuffer());
  assert.equal((await sharp(thumb).metadata()).width, 240);
  assert.equal((await req(id, 'DELETE', undefined, 'ravi-demo')).status, 403);
  assert.equal((await req(id, 'DELETE', undefined, 'asha-demo', { 'x-demo-fail': '1' })).status, 500);
  assert.equal((await req(id, 'DELETE', undefined, 'meera-demo')).status, 200);
  assert.equal((await init(id, png)).status, 410);

  for (const bad of ['not really a png', '\x89PNG\r\n\x1a\n EICAR-STANDARD-ANTIVIRUS-TEST-FILE']) {
    const other = crypto.randomUUID(), buf = Buffer.from(bad, 'latin1');
    await init(other, buf); await req(other + '/chunk?offset=0', 'PUT', buf);
    assert.equal((await req(other + '/complete', 'POST')).status, 422);
  }
});
