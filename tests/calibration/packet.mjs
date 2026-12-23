#!/usr/bin/env node
// Builds the compact critic packet for each captured site (ADR 0001, Phase 2). Uses no model tokens.
//   node tests/calibration/packet.mjs [--only slug1,slug2] [--data dir] [--out dir]
// Run it from ~/.cache/jury (or any folder where Playwright resolves), like shoot-all.mjs.
//
// For every shot page it writes up to two contact sheets instead of the ~30 single frames:
//   <page>-view.jpg      d-01-hero large, m-01-hero, first paint, gates, reduced motion, then desktop and phone scroll frames
//   <page>-interact.jpg  every hover pair (rest | hover), the page transition (d-90..92) and keyboard-focus frames
// Each tile is captioned with its file name, so the critic still cites `home/d-01-hero`. Alongside:
//   metrics.json  summary.json plus every report.json without its file list, the shared notes once, and the
//                 names of all frames (so the critic knows what was captured but not tiled)
//   audit.txt     the audit, as captured
//   brief.md      the critic brief from jury/references/quality-bar.md, pointed at this packet
// Output goes to data/packet/<slug>/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..');
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const data = path.resolve(opt('data', path.join(here, 'data')));
const outRoot = path.resolve(opt('out', path.join(data, 'packet')));
const only = new Set(opt('only', '').split(',').map((s) => s.trim()).filter(Boolean));
const { launch } = await import(pathToFileURL(path.join(repo, 'jury', 'scripts', 'browser.mjs')).href);

const WIDTH = 1600;
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
// n frames spread evenly over the list, first and last included
const spread = (list, n) => list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round(i * (list.length - 1) / (n - 1))]);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// A PNG's size, from its header.
const size = (file) => { const b = Buffer.alloc(24); const fd = fs.openSync(file, 'r'); fs.readSync(fd, b, 0, 24, 0); fs.closeSync(fd); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
// A frame `width` px wide, or with `box: [w, h]` scaled to fit inside it (at most 3x: hover crops come in any shape).
function tile(dir, file, width, box = null) {
  const src = pathToFileURL(path.join(dir, file)).href;
  let w = width, h = null;
  if (box) { const [nw, nh] = size(path.join(dir, file)); const k = Math.min(box[0] / nw, box[1] / nh, 3); w = Math.max(1, Math.round(nw * k)); h = Math.max(1, Math.round(nh * k)); }
  return `<figure style="width:${Math.max(w, box ? 90 : 0)}px"><img src="${src}" style="width:${w}px${h ? `;height:${h}px` : ''}"><figcaption>${esc(file.replace(/\.png$/, ''))}</figcaption></figure>`;
}
const row = (title, tiles) => tiles.length ? `<section><h2>${esc(title)}</h2><div class="row">${tiles.join('')}</div></section>` : '';

function sheets(dir, page) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort();
  const has = (f) => files.includes(f);
  const like = (re) => files.filter((f) => re.test(f));
  const view = [];
  // the first screen: desktop hero large, phone hero beside it, small frames of what came before or around it
  const side = [...like(/^d-00-/), ...like(/^r-00-gate/), ...like(/^r-0[12]-/)].map((f) => tile(dir, f, 230));
  const hero = [
    has('d-01-hero.png') ? tile(dir, 'd-01-hero.png', 1000) : '',
    ...like(/^m-0[01]-/).map((f) => tile(dir, f, 150)),
    side.length ? `<div class="col">${side.join('')}</div>` : '',
  ].filter(Boolean);
  view.push(row(`${page}: first screen (desktop 1440, phone 390, reduced motion)`, hero));
  view.push(row('desktop scroll', spread(like(/^d-0[2-9]-|^d-[1-8]\d-/), 4).map((f) => tile(dir, f, 388))));
  view.push(row('phone scroll', spread(like(/^m-(0[2-9]|[1-8]\d)-/), 8).map((f) => tile(dir, f, 188))));
  const interact = [];
  const hovers = like(/^h-\d+-rest\.png$/).map((rest) => {
    const hover = rest.replace('-rest', '-hover');
    return `<div class="pair">${tile(dir, rest, 0, [240, 160])}${has(hover) ? tile(dir, hover, 0, [240, 160]) : ''}</div>`;
  });
  interact.push(row(`${page}: hover targets, rest | hover (report.json hover.targets names each)`, hovers));
  interact.push(row('page transition and back', like(/^d-9\d-/).map((f) => tile(dir, f, 312))));
  interact.push(row('keyboard focus', spread(like(/^k-/), 4).map((f) => tile(dir, f, 388))));
  return { view: view.join(''), interact: interact.join(''), files };
}

const css = `body{margin:0;padding:8px;width:${WIDTH - 16}px;background:#fff;font:13px/1.2 ui-monospace,Menlo,Consolas,monospace;color:#111}
section{margin:0 0 10px}h2{font-size:14px;margin:0 0 4px;padding:3px 6px;background:#111;color:#fff}
.row{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-start}.col{display:flex;flex-direction:column;gap:6px}
.pair{display:flex;gap:2px;padding:3px;background:#ddd}figure{margin:0}img{display:block;outline:1px solid #999;image-rendering:auto}
figcaption{font-size:12px;padding:1px 2px;background:#ff0;color:#000;white-space:nowrap;overflow:hidden}`;

async function render(page, html, file) {
  const tmp = `${file}.html`;
  fs.writeFileSync(tmp, `<!doctype html><meta charset="utf-8"><style>${css}</style>${html}`);
  try {
    await page.goto(pathToFileURL(tmp).href, { waitUntil: 'load' });
    await page.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {}))));
    await page.screenshot({ path: file, fullPage: true, type: 'jpeg', quality: 82 });
  } finally { fs.rmSync(tmp, { force: true }); }
}

// The critic brief, as /jury gives it, with the Screenshots and Audit lines pointed at the packet.
function brief(dir) {
  const bar = path.join(repo, 'jury', 'references', 'quality-bar.md');
  const text = fs.readFileSync(bar, 'utf8');
  const block = /## Critic brief[\s\S]*?```\n([\s\S]*?)```/.exec(text)?.[1];
  if (!block) throw new Error('Critic brief not found in quality-bar.md');
  const evidence = `Rubric:      ${bar}, the "Score rubric" section
Screenshots: ${dir}. One or two contact sheets per page: <page>-view.jpg (first screen,
             scroll, reduced motion) and <page>-interact.jpg (hover pairs, page transition,
             keyboard focus). The yellow caption under each frame is its file name: cite it
             as <page>/<name>, e.g. home/d-01-hero. Prefixes: d- desktop 1440, m- phone 390,
             r- reduced motion, k- keyboard focus, d-90..92 page transition and back.
             h-NN-rest / h-NN-hover: one pointer target, clipped at the same coordinates,
             at rest and under the pointer. Scroll and focus frames are a spread, not all
             of them: metrics.json "frames" lists every frame that was captured.
Metrics:     ${path.join(dir, 'metrics.json')}: "summary" is summary.json, "pages" holds each
             page's report.json (hover.targets names each target, says whether it is primary
             and lists what changed), "notes" explains the fields.
Audit:       ${path.join(dir, 'audit.txt')}
`;
  const out = block.replace(/Rubric:[\s\S]*?\nAudit:[^\n]*\n/, evidence).replace('1. Open every screenshot.', '1. Open every contact sheet.');
  if (out === block) throw new Error('Critic brief layout changed: update packet.mjs');
  return out;
}

const sample = read(path.join(data, 'sample.json'));
const slugs = sample.sites.map((s) => s.slug).filter((s) => !only.size || only.has(s));
const browser = await launch({ software: true });
const page = await (await browser.newContext({ viewport: { width: WIDTH, height: 200 } })).newPage();
let built = 0;
for (const slug of slugs) {
  const shots = path.join(data, 'evidence', slug, 'shots');
  if (!fs.existsSync(path.join(shots, 'summary.json'))) { console.error(`skip ${slug}: no summary.json`); continue; }
  const dir = path.join(outRoot, slug);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const summary = read(path.join(shots, 'summary.json'));
  const metrics = { slug, summary, notes: null, pages: {}, frames: {} };
  const sheetsOut = [];
  for (const entry of summary) {
    const name = entry.page;
    const pageDir = path.join(shots, name);
    if (!fs.existsSync(path.join(pageDir, 'report.json'))) continue;
    const { files: _files, notes, ...report } = read(path.join(pageDir, 'report.json'));
    metrics.notes ??= notes;
    metrics.pages[name] = report;
    const s = sheets(pageDir, name);
    metrics.frames[name] = s.files.map((f) => f.replace(/\.png$/, ''));
    for (const [kind, html] of [['view', s.view], ['interact', s.interact]]) {
      if (!html) continue;
      const file = path.join(dir, `${name}-${kind}.jpg`);
      await render(page, html, file);
      sheetsOut.push(path.basename(file));
    }
  }
  fs.writeFileSync(path.join(dir, 'metrics.json'), JSON.stringify(metrics));
  const audit = path.join(data, 'evidence', slug, 'audit.txt');
  if (fs.existsSync(audit)) fs.copyFileSync(audit, path.join(dir, 'audit.txt'));
  fs.writeFileSync(path.join(dir, 'brief.md'), brief(dir));
  const bytes = fs.readdirSync(dir).reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
  console.log(`${slug}: ${sheetsOut.length} sheets, ${(bytes / 1e6).toFixed(1)} MB`);
  built++;
}
await browser.close();
console.log(`${built} packets in ${outRoot}`);
