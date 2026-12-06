// Checks jury/scripts/serve.mjs: byte ranges (206, 416, Accept-Ranges) so video can seek, and
// that it runs when the jury folder is reached through a symlink, as in ~/.claude/skills/jury.
//   node tests/serve/check.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../../jury/scripts/serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const jury = path.join(here, '..', '..', 'jury');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jury-serve-'));
const site = path.join(tmp, 'site');
fs.mkdirSync(site);
const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
fs.writeFileSync(path.join(site, 'clip.mp4'), body);
fs.writeFileSync(path.join(site, 'index.html'), '<!doctype html><title>t</title>');

const errors = [];
const expect = (cond, msg) => { if (!cond) errors.push(msg); };

// Ranges
const server = await serve(site, 0);
const base = `http://127.0.0.1:${server.address().port}`;
const get = async (range, method = 'GET') => {
  const r = await fetch(`${base}/clip.mp4`, { method, headers: range ? { range } : {} });
  return { status: r.status, h: r.headers, buf: Buffer.from(await r.arrayBuffer()) };
};
const cases = [
  [undefined, 200, 0, 999],
  ['bytes=0-99', 206, 0, 99],
  ['bytes=500-', 206, 500, 999],
  ['bytes=-100', 206, 900, 999],
  ['bytes=990-5000', 206, 990, 999],
  ['bytes=0-0', 206, 0, 0],
  ['bytes=0-1,5-9', 200, 0, 999], // several ranges: send it all
  ['items=0-9', 200, 0, 999], // unknown unit: ignore
];
for (const [range, status, start, end] of cases) {
  const r = await get(range);
  const want = body.subarray(start, end + 1);
  expect(r.status === status, `${range}: status ${r.status}, want ${status}`);
  expect(r.h.get('accept-ranges') === 'bytes', `${range}: Accept-Ranges ${r.h.get('accept-ranges')}`);
  expect(+r.h.get('content-length') === want.length, `${range}: Content-Length ${r.h.get('content-length')}, want ${want.length}`);
  expect(r.buf.equals(want), `${range}: body is ${r.buf.length} bytes, not bytes ${start}-${end}`);
  if (status === 206) expect(r.h.get('content-range') === `bytes ${start}-${end}/1000`, `${range}: Content-Range ${r.h.get('content-range')}`);
}
for (const range of ['bytes=1000-', 'bytes=5000-6000', 'bytes=-0']) {
  const r = await get(range);
  expect(r.status === 416, `${range}: status ${r.status}, want 416`);
  expect(r.h.get('content-range') === 'bytes */1000', `${range}: Content-Range ${r.h.get('content-range')}`);
}
const head = await get('bytes=0-99', 'HEAD');
expect(head.status === 206 && head.buf.length === 0 && head.h.get('content-length') === '100', `HEAD range: ${head.status}, ${head.buf.length} bytes`);
const bad = await fetch(`${base}/%E0%A4%A`);
expect(bad.status === 404, `malformed URL: status ${bad.status}, want 404`);
server.close();

// Symlinked skill folder (a junction on Windows, which needs no admin rights)
const link = path.join(tmp, 'jury-link');
fs.symlinkSync(path.resolve(jury), link, process.platform === 'win32' ? 'junction' : 'dir');
const script = path.join(link, 'scripts', 'serve.mjs');
const missing = spawnSync(process.execPath, [script, path.join(tmp, 'no-such-dir')], { encoding: 'utf8' });
expect(missing.status === 1 && /No folder/.test(missing.stderr), `symlinked run on a missing folder: exit ${missing.status}, stderr ${JSON.stringify(missing.stderr)}`);
const child = spawn(process.execPath, [script, site, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
const url = await new Promise((ok) => {
  let out = '';
  const t = setTimeout(() => ok(null), 10000);
  child.stdout.on('data', (d) => { out += d; const m = out.match(/at (http:\S+)/); if (m) { clearTimeout(t); ok(m[1]); } });
  child.on('exit', () => { clearTimeout(t); ok(null); });
});
expect(url, 'symlinked run did not start the server');
if (url) {
  const r = await fetch(`${url}clip.mp4`, { headers: { range: 'bytes=0-99' } });
  expect(r.status === 206, `symlinked server: status ${r.status}, want 206`);
}
child.kill();
fs.rmSync(tmp, { recursive: true, force: true });

if (errors.length) { console.error(errors.map((e) => `FAIL ${e}`).join('\n')); process.exit(1); }
console.log('ok serve: ranges, 416, HEAD, malformed URL, symlinked run');
