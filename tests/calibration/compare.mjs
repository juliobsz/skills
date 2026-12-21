#!/usr/bin/env node
// Phase 2 check (ADR 0001, section 5): does the packet critic score like the full-evidence critic?
//   node tests/calibration/compare.mjs [--data dir]
// Reads data/critic/full/<slug>.md and data/critic/packet/<slug>-<n>.md, taking the last fenced json block of
// each (the scores). For each site and score:
//   gap   = |mean of the packet runs - the full run|, how far the packet moves the score
//   noise = |packet run 1 - packet run 2|, how far a rerun of the same critic moves it
// The packet is accepted when the mean gap on the overall is no larger than the mean noise. The noise is also
// the critic's retest noise: above 0.3 on the overall, each site gets the median of 3 packet critics instead of 1.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const data = path.resolve(opt('data', path.join(here, 'data')));
const KEYS = ['overall', 'design', 'usability', 'creativity', 'content', 'semantics_seo', 'animations', 'accessibility', 'wpo', 'responsive', 'markup'];

function scores(file) {
  if (!fs.existsSync(file)) return null;
  const blocks = [...fs.readFileSync(file, 'utf8').matchAll(/```json\s*([\s\S]*?)```/g)];
  if (!blocks.length) return { error: 'no json block' };
  try {
    const s = JSON.parse(blocks.at(-1)[1]);
    // the overall is recomputed from the four categories, so an arithmetic slip in a reply can't skew the check
    const w = 0.4 * s.design + 0.3 * s.usability + 0.2 * s.creativity + 0.1 * s.content;
    return KEYS.every((k) => k === 'overall' || Number.isFinite(s[k])) ? { ...s, overall: +w.toFixed(2), statedOverall: s.overall } : { error: 'missing scores' };
  } catch (e) { return { error: e.message }; }
}

const fullDir = path.join(data, 'critic', 'full'), packetDir = path.join(data, 'critic', 'packet');
const slugs = [...new Set(fs.readdirSync(packetDir).map((f) => /^(.+)-\d+\.md$/.exec(f)?.[1]).filter(Boolean))].sort();
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const rows = [], gaps = Object.fromEntries(KEYS.map((k) => [k, []])), noises = Object.fromEntries(KEYS.map((k) => [k, []]));
for (const slug of slugs) {
  const full = scores(path.join(fullDir, `${slug}.md`));
  const runs = fs.readdirSync(packetDir).filter((f) => f.startsWith(`${slug}-`) && /-\d+\.md$/.test(f)).sort().map((f) => scores(path.join(packetDir, f)));
  const bad = [full, ...runs].find((s) => !s || s.error);
  if (bad !== undefined || runs.length < 2) { rows.push(`${slug}: incomplete (${!full ? 'no full run' : full.error || runs.find((r) => r?.error)?.error || `${runs.length} packet runs`})`); continue; }
  for (const k of KEYS) {
    gaps[k].push(Math.abs(mean(runs.map((r) => r[k])) - full[k]));
    noises[k].push(Math.abs(runs[0][k] - runs[1][k]));
  }
  rows.push(`${slug}: full ${full.overall}  packet ${runs.map((r) => r.overall).join(' / ')}`);
}
console.log(rows.join('\n'));
const n = gaps.overall.length;
if (!n) { console.log('\nNo complete site yet.'); process.exit(0); }
console.log(`\n${n} complete sites. Mean absolute difference per score:`);
console.log(`${'score'.padEnd(14)} ${'gap (packet vs full)'.padStart(22)} ${'noise (packet vs packet)'.padStart(26)}`);
for (const k of KEYS) console.log(`${k.padEnd(14)} ${mean(gaps[k]).toFixed(2).padStart(22)} ${mean(noises[k]).toFixed(2).padStart(26)}`);
const gap = mean(gaps.overall), noise = mean(noises.overall);
console.log(`\nPacket ${gap <= noise ? "ACCEPTED" : "NOT accepted"}: overall gap ${gap.toFixed(3)} ${gap <= noise ? '<=' : '>'} noise ${noise.toFixed(3)}.`);
console.log(`Retest noise ${noise.toFixed(2)} ${noise > 0.3 ? '> 0.3: score each site as the median of 3 packet critics' : '<= 0.3: one packet critic per site'}.`);
if (n < 6) console.log(`(Only ${n} of 6 sites: provisional.)`);
