#!/usr/bin/env node
// Deterministic, diverse calibration sample. --swap-failed consumes the ordered reserves.
//   node tests/calibration/sample.mjs [--seed 1] [--sotd 24] [--hm 18] [--nominees 18] [--swap-failed] [--replace slug1,slug2 --reason "maintenance page"]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The batch lock in data/shoot.lock holds the owner's PID. A lock whose PID is gone, or that is empty or garbled (a
// process killed between creating and writing it), is stale. Returns a release that removes the lock only while it is
// still ours.
export function takeLock(lock) {
  for (let tries = 0; ; tries++) {
    try { fs.writeFileSync(lock, String(process.pid), { flag: 'wx' }); break; } catch (e) { if (e.code !== 'EEXIST' || tries) throw e; }
    const pid = parseInt(fs.readFileSync(lock, 'utf8'), 10);
    let alive = Number.isInteger(pid) && pid > 0;
    if (alive) try { process.kill(pid, 0); } catch (e) { if (e.code === 'ESRCH') alive = false; else throw e; }
    if (alive) throw new Error(`Another batch is running (PID ${pid})`);
    fs.rmSync(lock, { force: true });
  }
  return () => { try { if (fs.readFileSync(lock, 'utf8') === String(process.pid)) fs.unlinkSync(lock); } catch {} };
}

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const dir = path.resolve(opt('data', path.join(path.dirname(fileURLToPath(import.meta.url)), 'data')));
const file = path.join(dir, 'sample.json');
const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const tiers = ['sotd', 'hm', 'nominee'];
const forcedTrain = new Set(['lpas', 'maria-vasilyeva-portfolio']);
const tally = (sites, key) => {
  const counts = {};
  for (const s of sites) for (const t of new Set(s[key] || [])) counts[t] = (counts[t] || 0) + 1;
  return counts;
};
function summary(sample) {
  for (const tier of tiers) for (const split of ['train', 'test']) {
    const sites = sample.sites.filter((s) => s.tier === tier && s.split === split);
    const scores = sites.map((s) => s.overall).filter(Number.isFinite);
    console.log(`${tier} ${split}: ${sites.length}${scores.length ? `; scores ${Math.min(...scores)}–${Math.max(...scores)}` : ''}`);
    console.log(`  niche: ${JSON.stringify(tally(sites, 'niche'))}`);
    console.log(`  tech: ${JSON.stringify(tally(sites, 'tech'))}`);
  }
}

function swapSites(sample, { only, reasonFor, strict = false, log = console.log }) {
  const replacements = [];
  const used = new Set([...sample.sites.map((s) => s.slug), ...(sample.swaps || []).map((s) => s.from)]);
  for (let i = 0; i < sample.sites.length; i++) {
    const site = sample.sites[i];
    if (only && !only.has(site.slug)) continue;
    const failure = reasonFor(site);
    if (!failure) continue;
    const reserve = sample.reserve[site.tier];
    const next = reserve.findIndex((s) => !used.has(s.slug) && (site.split !== 'test' || !forcedTrain.has(s.slug)));
    if (next < 0) {
      const message = `No reserve for ${site.slug} (${site.tier}/${site.split})`;
      if (strict) throw new Error(message);
      log(message); continue;
    }
    const [replacement] = reserve.splice(next, 1);
    replacements.push({ from: site.slug, to: replacement.slug });
    sample.sites[i] = { ...replacement, split: site.split };
    used.add(replacement.slug);
    (sample.swaps ||= []).push({ from: site.slug, to: replacement.slug, tier: site.tier, split: site.split, at: new Date().toISOString(), reason: failure.reason });
    log(`Swapped ${site.slug} -> ${replacement.slug} (${site.tier}/${site.split})`);
  }
  return replacements;
}

export function swapFailed(sample, { data = dir, only, log = console.log } = {}) {
  return swapSites(sample, { only, log, reasonFor: (site) => {
    const status = path.join(data, 'evidence', site.slug, 'status.json');
    if (!fs.existsSync(status)) return null;
    const result = read(status);
    return result.ok === false ? { reason: result.error } : null;
  } });
}

function replaceSites() {
  const slugs = new Set(opt('replace', '').split(',').map((s) => s.trim()).filter(Boolean));
  const reason = opt('reason', '');
  if (!slugs.size || !reason.trim() || reason.startsWith('--')) throw new Error('--replace needs slugs and --reason needs a reason');
  if (args.includes('--swap-failed')) throw new Error('Use --replace or --swap-failed, not both');
  const release = takeLock(path.join(dir, 'shoot.lock'));
  try {
    const progressFile = path.join(dir, 'progress.json');
    if (fs.existsSync(progressFile) && read(progressFile).pendingSwap) throw new Error('Resume shoot-all to finish its pending swap before replacing sites');
    const sample = read(file);
    for (const slug of slugs) if (!sample.sites.some((s) => s.slug === slug)) throw new Error(`Unknown sample slug: ${slug}`);
    const messages = [];
    const swaps = swapSites(sample, { only: slugs, reasonFor: () => ({ reason }), strict: true, log: (line) => messages.push(line.replace(/^Swapped /, '')) });
    const moves = swaps.map(({ from }) => [path.join(dir, 'evidence', from), path.join(dir, 'evidence-swapped', from)]).filter(([source]) => fs.existsSync(source));
    for (const [, destination] of moves) if (fs.existsSync(destination)) throw new Error(`Archived evidence already exists: ${destination}`);
    const moved = [];
    try {
      for (const [source, destination] of moves) {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.renameSync(source, destination); moved.push([source, destination]);
      }
      fs.writeFileSync(file + '.tmp', JSON.stringify(sample, null, 2) + '\n');
      fs.renameSync(file + '.tmp', file);
    } catch (e) {
      for (const [source, destination] of moved.reverse()) fs.renameSync(destination, source);
      throw e;
    }
    for (const message of messages) console.log(message);
    return sample;
  } finally { release(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let sample;
  if (args.includes('--replace')) {
    replaceSites();
    process.exit(0);
  } else if (args.includes('--swap-failed')) {
    sample = read(file);
    swapFailed(sample);
  } else {
    const seed = +opt('seed', 1);
    const counts = { sotd: +opt('sotd', 24), hm: +opt('hm', 18), nominee: +opt('nominees', 18) };
    if (!Number.isInteger(seed) || Object.values(counts).some((n) => !Number.isInteger(n) || n < 0)) throw new Error('Seed and counts must be integers; counts must be nonnegative');
    let state = seed >>> 0;
    const random = () => { state += 0x6D2B79F5; let t = state; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const dataset = read(path.join(dir, 'sites.json')).sites.filter((s) => {
      try { const u = new URL(s.url); return ['http:', 'https:'].includes(u.protocol) && !/(^|\.)awwwards\.com$/i.test(u.hostname); } catch { return false; }
    });
    sample = { seed, createdAt: new Date().toISOString(), counts, sites: [], reserve: { sotd: [], hm: [], nominee: [] } };
    for (const tier of tiers) {
      const pool = dataset.filter((s) => s.award === tier).sort((a, b) => a.slug.localeCompare(b.slug, 'en')).map((s) => ({ slug: s.slug, url: s.url, tier, niche: [...new Set(s.niche || [])], tech: [...new Set(s.tech || [])], overall: s.jury?.overall ?? null }));
      if (pool.length < counts[tier] + 8) throw new Error(`Not enough eligible ${tier} sites for sample plus 8 reserves`);
      const bins = new Map();
      if (tier === 'sotd') {
        if (counts[tier] % 4) throw new Error('--sotd must be divisible by 4');
        if (pool.some((s) => !Number.isFinite(s.overall))) throw new Error('SOTD missing jury.overall');
        [...pool].sort((a, b) => a.overall - b.overall || a.slug.localeCompare(b.slug, 'en')).forEach((s, i) => bins.set(s.slug, Math.floor(i * 4 / pool.length)));
      }
      const selected = [];
      const pick = (eligible) => {
        const tallies = { niche: tally(selected, 'niche'), tech: tally(selected, 'tech') };
        const ranked = eligible.map((s) => ({ s, tie: random(), score: ['niche', 'tech'].reduce((n, k) => n + s[k].reduce((v, t) => v + 1 / (1 + (tallies[k][t] || 0)), 0) / Math.max(1, s[k].length), 0) }));
        ranked.sort((a, b) => b.score - a.score || a.tie - b.tie);
        const s = ranked[0].s;
        pool.splice(pool.indexOf(s), 1);
        selected.push(s);
        return s;
      };
      for (let i = 0; i < counts[tier]; i++) {
        const eligible = tier === 'sotd' ? pool.filter((s) => bins.get(s.slug) === i % 4) : pool;
        if (!eligible.length) throw new Error(`Not enough sites in score bin ${i % 4}`);
        pick(eligible);
      }
      const chosen = [...selected];
      for (let i = 0; i < 8; i++) sample.reserve[tier].push(pick(pool));
      const testCount = Math.round(counts[tier] * ({ sotd: 10 / 24, hm: 7 / 18, nominee: 8 / 18 }[tier]));
      const test = [];
      const targets = { niche: tally(chosen, 'niche'), tech: tally(chosen, 'tech') };
      // Distribute any remainder across alternating low/high score bins.
      const quota = Array(4).fill(Math.floor(testCount / 4));
      for (const b of [0, 2, 1, 3].slice(0, testCount % 4)) quota[b]++;
      for (let i = 0; i < testCount; i++) {
        const candidates = chosen.filter((s) => !test.includes(s) && !forcedTrain.has(s.slug) && (tier !== 'sotd' || test.filter((t) => bins.get(t.slug) === bins.get(s.slug)).length < quota[bins.get(s.slug)]));
        const ranked = candidates.map((s) => {
          const after = [...test, s];
          const loss = ['niche', 'tech'].reduce((sum, k) => {
            const actual = tally(after, k);
            return sum + Object.entries(targets[k]).reduce((n, [t, count]) => n + ((actual[t] || 0) - count * after.length / chosen.length) ** 2 / count, 0);
          }, 0);
          return { s, loss, tie: random() };
        }).sort((a, b) => a.loss - b.loss || a.tie - b.tie);
        if (!ranked.length) throw new Error(`Cannot allocate ${tier} test split with forced-train constraints`);
        test.push(ranked[0].s);
      }
      sample.sites.push(...chosen.map((s) => ({ ...s, split: test.includes(s) ? 'test' : 'train' })));
    }
  }
  fs.writeFileSync(file, JSON.stringify(sample, null, 2) + '\n');
  summary(sample);

}
