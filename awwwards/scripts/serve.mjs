#!/usr/bin/env node
// Generated from jury/scripts/serve.mjs by tests/_gen/build.py; edit there, not here.
// Zero-dependency static server for a built site (clean URLs, 404.html, correct MIME types,
// byte ranges so video can seek and scroll-scrub).
// For static output folders (Astro dist/, Next `output: 'export'` out/, Vite dist/).
//   node serve.mjs [dist] [--port 4400]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.avif': 'image/avif', '.gif': 'image/gif', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.xml': 'application/xml',
  '.txt': 'text/plain', '.glb': 'model/gltf-binary', '.mp3': 'audio/mpeg',
};

/**
 * Parse a `Range` header against a file of `size` bytes. Returns [start, end] (inclusive) for one
 * satisfiable range, 'unsatisfiable' when it asks only for bytes past the end, and null when there
 * is no usable header (absent, malformed, not bytes, or several ranges), which means send it all.
 */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') { // suffix: the last N bytes
    const n = +m[2];
    if (n === 0) return 'unsatisfiable';
    start = Math.max(0, size - n); end = size - 1;
  } else {
    start = +m[1]; end = m[2] === '' ? size - 1 : Math.min(+m[2], size - 1);
    if (m[2] !== '' && +m[2] < start) return null;
  }
  if (start >= size || size === 0) return 'unsatisfiable';
  return [start, end];
}

/** Serve `dir` on 127.0.0.1:`port` (0 = any free port). Resolves to the http.Server. */
export function serve(dir, port = 4400) {
  const root = path.resolve(dir);
  const resolve = (p) => {
    let clean;
    try { clean = path.normalize(decodeURIComponent(p.split('?')[0])).replace(/^([/\\])+/, ''); } catch { return null; }
    const base = path.join(root, clean);
    if (!base.startsWith(root)) return null;
    for (const c of [base, path.join(base, 'index.html'), base + '.html']) {
      try { if (fs.statSync(c).isFile()) return c; } catch {}
    }
    return null;
  };
  const server = http.createServer((req, res) => {
    const file = resolve(req.url || '/');
    const f = file || path.join(root, '404.html');
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('Not found'); }
    const size = fs.statSync(f).size;
    const headers = { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' };
    if (!file) { res.writeHead(404, { ...headers, 'content-length': size }); return fs.createReadStream(f).pipe(res); }
    headers['accept-ranges'] = 'bytes';
    const range = parseRange(req.headers.range, size);
    if (range === 'unsatisfiable') {
      res.writeHead(416, { ...headers, 'content-range': `bytes */${size}` });
      return res.end();
    }
    if (range) {
      const [start, end] = range;
      res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(f, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, 'content-length': size });
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(f).pipe(res);
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok(server)));
}

// Run as a script? Node loads the main module by its real path, so import.meta.url has symlinks
// resolved while argv[1] keeps the path as typed (e.g. ~/.claude/skills/jury linked to a clone).
// Compare real paths, or a symlinked run would skip this block and exit 0 without serving.
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const dir = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--port') || 'dist';
  const pi = args.indexOf('--port');
  if (!fs.existsSync(dir)) { console.error(`No folder ${path.resolve(dir)}. Build first.`); process.exit(1); }
  const server = await serve(dir, pi > -1 ? +args[pi + 1] : 4400);
  console.log(`serving ${path.resolve(dir)} at http://127.0.0.1:${server.address().port}/`);
}
