const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const scan = require('./scan');

const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const MAX = 10 * 1024 * 1024, CHUNK = 256 * 1024;
const TYPES = { 'image/jpeg': 'ffd8ff', 'image/png': '89504e470d0a1a0a', 'application/pdf': '255044462d' };
// Demo accounts only. Replace with real authentication before production.
const USERS = {
  'asha-demo': { name: 'Asha', role: 'volunteer' }, 'ravi-demo': { name: 'Ravi', role: 'volunteer' },
  'meera-demo': { name: 'Meera', role: 'coordinator' }, 'guest-demo': { name: 'Guest', role: 'viewer' },
};
const items = new Map(), locks = new Map(), deleted = new Set(), clients = new Set();
const file = (id, ext) => path.join(DATA, `${id}.${ext}`);
const fail = (status, message, extra) => Object.assign(new Error(message), { status, extra });
const save = it => fs.writeFile(file(it.id, 'json'), JSON.stringify(it));
const send = res => res.write(`data: ${JSON.stringify([...items.values()])}\n\n`);
const broadcast = () => clients.forEach(send);

// One operation at a time per upload, so chunk, complete and delete cannot interleave.
function lock(id, fn) {
  const run = (locks.get(id) || Promise.resolve()).then(fn);
  const tail = run.catch(() => {}).then(() => { if (locks.get(id) === tail) locks.delete(id); });
  locks.set(id, tail);
  return run;
}
async function body(req, limit) {
  const parts = []; let size = 0;
  for await (const p of req) {
    if ((size += p.length) <= limit) parts.push(p);
  }
  if (size > limit) throw fail(413, 'Request is too large');
  return Buffer.concat(parts);
}
async function remove(id) {
  items.delete(id);
  await Promise.all(['part', 'file', 'thumb', 'json'].map(e => fs.rm(file(id, e), { force: true })));
}
const owned = (id, user) => {
  const it = items.get(id);
  if (!it) throw fail(404, 'Upload no longer exists');
  if (it.owner !== user.name && user.role !== 'coordinator') throw fail(403, 'This is not your upload');
  return it;
};
async function complete(it) {
  if (it.status === 'ready') return it;                       // safe to retry
  if (it.received !== it.size) throw fail(409, 'Upload is incomplete', { received: it.received });
  const part = file(it.id, 'part');
  try {
    const head = (await fs.readFile(part)).subarray(0, 8).toString('hex');
    if (!head.startsWith(TYPES[it.type])) throw new Error('File content does not match its type');
    await scan(part);
    const source = it.type === 'application/pdf'
      ? Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="#e8eee9"/><text x="120" y="102" font-size="36" text-anchor="middle" fill="#1d4d3a">PDF</text></svg>')
      : part;
    await sharp(source).rotate().resize(240, 180, { fit: 'cover' }).webp().toFile(file(it.id, 'thumb'));
  } catch (e) {
    await remove(it.id); broadcast();
    throw fail(422, e.message);
  }
  await fs.rename(part, file(it.id, 'file'));
  it.status = 'ready'; await save(it); broadcast();
  return it;
}

async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const json = (code, data) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));
  if (req.method === 'GET' && url.pathname === '/')
    return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      .end(await fs.readFile(path.join(__dirname, 'public/index.html')));

  const token = req.headers.authorization?.replace('Bearer ', '') || url.searchParams.get('token');
  const user = Object.hasOwn(USERS, token) && USERS[token];
  if (!user) throw fail(401, 'Unknown access code');
  if (url.pathname === '/api/me') return json(200, user);
  if (url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    res.write('retry: 2000\n\n'); clients.add(res); send(res);
    return req.on('close', () => clients.delete(res));
  }
  const [, id, action] = url.pathname.match(/^\/api\/uploads\/([0-9a-f-]{36})(?:\/(\w+))?$/) || [];
  if (!id) throw fail(404, 'Not found');
  if (req.method === 'GET') {
    const it = items.get(id);
    if (it?.status !== 'ready' || !['file', 'thumb'].includes(action)) throw fail(404, 'Not found');
    const data = await fs.readFile(file(id, action));
    return res.writeHead(200, { 'content-type': action === 'thumb' ? 'image/webp' : it.type,
      'x-content-type-options': 'nosniff' }).end(data);
  }
  if (user.role === 'viewer') throw fail(403, 'Viewers cannot change files');
  // Read the body before locking so a slow client does not hold the lock.
  const data = await body(req, CHUNK);

  const result = await lock(id, async () => {
    if (req.method === 'POST' && !action) {
      if (deleted.has(id)) throw fail(410, 'Upload was cancelled');
      if (items.has(id)) return owned(id, user);              // safe to retry
      const { name, size, type } = JSON.parse(data);
      if (!Object.hasOwn(TYPES, type)) throw fail(415, 'Only JPG, PNG and PDF files are allowed');
      if (!Number.isInteger(size) || size < 1 || size > MAX) throw fail(413, 'File must be between 1 byte and 10 MB');
      const it = { id, name: String(name).slice(0, 120), size, type, owner: user.name, received: 0, status: 'uploading' };
      await fs.writeFile(file(id, 'part'), ''); await save(it);
      items.set(id, it); broadcast(); return it;
    }
    if (req.method === 'DELETE') {
      if (items.has(id)) owned(id, user);
      if (req.headers['x-demo-fail']) throw fail(500, 'Simulated server error');
      deleted.add(id); await remove(id); broadcast(); return {};
    }
    const it = owned(id, user);
    if (req.method === 'PUT' && action === 'chunk') {
      const offset = Number(url.searchParams.get('offset'));
      if (it.status !== 'uploading' || offset !== it.received) throw fail(409, 'Offset mismatch', { received: it.received });
      if (offset + data.length > it.size) throw fail(413, 'Chunk goes past the file size');
      await fs.appendFile(file(id, 'part'), data);
      it.received += data.length; broadcast(); return it;
    }
    if (req.method === 'POST' && action === 'complete') return complete(it);
    throw fail(404, 'Not found');
  });
  json(200, result);
}

async function start(port) {
  await fs.mkdir(DATA, { recursive: true });
  for (const f of await fs.readdir(DATA)) if (f.endsWith('.json')) {
    const it = JSON.parse(await fs.readFile(path.join(DATA, f)));
    if (it.status !== 'ready') {                              // resume from what is on disk
      const stat = await fs.stat(file(it.id, 'part')).catch(() => null);
      if (!stat) { await remove(it.id); continue; }
      it.received = stat.size;
    }
    items.set(it.id, it);
  }
  const server = http.createServer((req, res) => route(req, res).catch(e => {
    if (!e.status) console.error(e);
    res.writeHead(e.status || 500, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: e.status ? e.message : 'Server error', ...e.extra }));
  }));
  return new Promise(ok => server.listen(port, () => ok(server)));
}
if (require.main === module) start(process.env.PORT || 3000).then(() => console.log('http://localhost:' + (process.env.PORT || 3000)));
module.exports = start;
