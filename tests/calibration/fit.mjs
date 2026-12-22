#!/usr/bin/env node
// Phase 3 and 4 (ADR 0001, sections 2, 3 and 6): fit the critic-to-jury mapping and compare it with the baselines.
//   node tests/calibration/fit.mjs [--critic dir]  training set only: leave-one-out on the 35 train sites
//     --critic: the folder of critic replies under data/ (default critic/packet; e.g. critic/astra/ladder)
//     --median: each site's score is the per-category median of its runs -1, -2 and -3 (ADR 0001 section 5)
//   node tests/calibration/fit.mjs --test --once   Phase 4: fit on train, score the test set ONE time
// Critic scores come from data/<critic dir>/<slug>-1.md (the last fenced json block; the overall is recomputed
// from the four categories). Jury truth and tags come from data/sites.json.
//
// Every site has a target range: a Site of the Day its published overall, an Honorable Mention 6.5 to 7.2, a
// nominee that never won below 6.5. The interval error is the distance from the estimate to that range (0 inside).
// Models, each fitted by minimizing the mean interval error:
//   constant  one value for every site
//   offset    critic + c
//   line      a + b * critic (kept only if it beats the offset in leave-one-out)
//   tags      mean target plus shrunk per-tag deviations, niche and tech tags, fitted on every scraped site
//             outside the test set (it needs no screenshots)
// Writes data/fit.json with the fitted parameters and the metrics.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const data = path.resolve(opt('data', path.join(here, 'data')));
const testMode = args.includes('--test');
const criticDir = path.join(data, opt('critic', path.join('critic', 'packet')));
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

const sample = read(path.join(data, 'sample.json'));
const scraped = read(path.join(data, 'sites.json')).sites;
const bySlug = new Map(scraped.map((s) => [s.slug, s]));
const split = new Map(sample.sites.map((s) => [s.slug, s.split]));

const HM = [6.5, 7.2], NOMINEE_TOP = 6.5;
const range = (s) => s.award === 'sotd' ? [s.jury.overall, s.jury.overall] : s.award === 'hm' ? HM : [-Infinity, NOMINEE_TOP];
const center = (s) => s.award === 'sotd' ? s.jury.overall : s.award === 'hm' ? 6.85 : 6.0; // for tie-breaks and the tag model
const err = (est, s) => { const [lo, hi] = range(s); return Math.max(lo - est, est - hi, 0); };
const tierOf = (est) => est >= 7.2 ? 'sotd' : est >= 6.5 ? 'hm' : 'nominee';
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

const MEDIAN = args.includes('--median');
const SCORE_KEYS = ['design', 'usability', 'creativity', 'content', 'semantics_seo', 'animations', 'accessibility', 'wpo', 'responsive', 'markup'];
function reply(file) {
  if (!fs.existsSync(file)) return null;
  const blocks = [...fs.readFileSync(file, 'utf8').matchAll(/```json\s*([\s\S]*?)```/g)];
  if (!blocks.length) return null;
  try {
    const s = JSON.parse(blocks.at(-1)[1]);
    return ['design', 'usability', 'creativity', 'content'].every((k) => Number.isFinite(s[k])) ? s : null;
  } catch { return null; }
}
// One critic (<slug>-1.md), or with --median the per-score median of <slug>-1..3.md (all three required).
function critic(slug) {
  const runs = (MEDIAN ? [1, 2, 3] : [1]).map((n) => reply(path.join(criticDir, `${slug}-${n}.md`)));
  if (runs.some((r) => !r)) return null;
  const med = (xs) => { const v = xs.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : null; };
  const s = Object.fromEntries(SCORE_KEYS.map((k) => [k, med(runs.map((r) => r[k]))]));
  return { ...s, overall: 0.4 * s.design + 0.3 * s.usability + 0.2 * s.creativity + 0.1 * s.content };
}

// Grid search: the parameters with the lowest mean interval error; ties go to the estimate closest to each
// site's range center, so a flat optimum still lands somewhere sensible.
function best(cands, sites, predict) {
  let top = null;
  for (const p of cands) {
    const e = mean(sites.map((s) => err(predict(p, s), s)));
    const tie = mean(sites.map((s) => Math.abs(predict(p, s) - center(s))));
    if (!top || e < top.e - 1e-12 || (Math.abs(e - top.e) <= 1e-12 && tie < top.tie)) top = { p, e, tie };
  }
  return top.p;
}
const grid = (lo, hi, step) => Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => +(lo + i * step).toFixed(4));
const models = {
  constant: { fit: (sites) => best(grid(4, 9, 0.01), sites, (c) => c), predict: (c) => c },
  offset: { fit: (sites) => best(grid(-3, 4, 0.01), sites, (c, s) => s.critic.overall + c), predict: (c, s) => s.critic.overall + c },
  line: {
    fit: (sites) => best(grid(0, 2, 0.05).flatMap((b) => grid(-6, 8, 0.02).map((a) => [a, b])), sites, ([a, b], s) => a + b * s.critic.overall),
    predict: ([a, b], s) => a + b * s.critic.overall,
  },
  tags: {
    // mean target plus the average of the site's tag deviations, each shrunk toward 0 by n/(n+5)
    fit: (sites) => {
      const mu = mean(sites.map(center));
      const acc = new Map();
      for (const s of sites) for (const t of tagsOf(s)) { const a = acc.get(t) || { sum: 0, n: 0 }; a.sum += center(s) - mu; a.n++; acc.set(t, a); }
      return { mu, w: Object.fromEntries([...acc].map(([t, a]) => [t, a.sum / (a.n + 5)])) };
    },
    predict: ({ mu, w }, s) => { const ts = tagsOf(s).filter((t) => t in w); return mu + (ts.length ? mean(ts.map((t) => w[t])) : 0); },
  },
};
function tagsOf(s) { return [...new Set([...(s.niche || []).map((t) => `niche:${t}`), ...(s.tech || []).map((t) => `tech:${t.toLowerCase()}`)])]; }

function metrics(rows, constant = false) {
  const e = rows.map((r) => err(r.est, r.site));
  const sotd = rows.filter((r) => r.site.award === 'sotd');
  // Spearman between the estimate and the tier order (nominee < hm < sotd), average ranks for ties
  const rank = (xs) => { const o = xs.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = []; for (let i = 0; i < o.length;) { let j = i; while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++; for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2; i = j + 1; } return r; };
  const ra = rank(rows.map((r) => r.est)), rb = rank(rows.map((r) => ({ nominee: 0, hm: 1, sotd: 2 })[r.site.award]));
  const ma = mean(ra), mb = mean(rb);
  const cov = mean(ra.map((x, i) => (x - ma) * (rb[i] - mb))), sd = (xs, m) => Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
  return {
    n: rows.length,
    meanError: +mean(e).toFixed(3),
    within03: +(e.filter((x) => x <= 0.3).length / e.length).toFixed(3),
    tierAccuracy: +(rows.filter((r) => tierOf(r.est) === r.site.award).length / rows.length).toFixed(3),
    sotdError: sotd.length ? +mean(sotd.map((r) => Math.abs(r.est - r.site.jury.overall))).toFixed(3) : null,
    // a constant has no order to correlate (its leave-one-out values differ only by which site was left out)
    spearman: constant ? null : +(cov / (sd(ra, ma) * sd(rb, mb) || 1)).toFixed(3),
  };
}

// Training sites with a critic score; the tag model also learns from every scraped site outside the test set.
const withCritic = (slugs) => slugs.map((slug) => ({ ...bySlug.get(slug), critic: critic(slug) }));
const trainSlugs = sample.sites.filter((s) => s.split === 'train').map((s) => s.slug);
const testSlugs = sample.sites.filter((s) => s.split === 'test').map((s) => s.slug);
const train = withCritic(trainSlugs);
const missing = train.filter((s) => !s.critic).map((s) => s.slug);
const scored = train.filter((s) => s.critic);
const tagPool = scraped.filter((s) => split.get(s.slug) !== 'test');
console.log(`train: ${scored.length} of ${train.length} sites have a critic score${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
if (scored.length < 10) process.exit(0);

const out = { critic: path.relative(data, criticDir), median: MEDIAN, train: {}, params: {} };
// Leave-one-out on the training set. The tag model leaves the site out of its larger pool the same way.
for (const [name, m] of Object.entries(models)) {
  const rows = scored.map((s) => {
    const pool = name === 'tags' ? tagPool.filter((x) => x.slug !== s.slug) : scored.filter((x) => x.slug !== s.slug);
    return { site: s, est: m.predict(m.fit(pool), s) };
  });
  out.train[name] = metrics(rows, name === 'constant');
  out.params[name] = m.fit(name === 'tags' ? tagPool : scored);
}
const useLine = out.train.line.meanError < out.train.offset.meanError;
out.chosen = useLine ? 'line' : 'offset';

// Per category, on Sites of the Day only (the only tier with category votes): critic category + c against the jury's.
out.categories = {};
const sotdTrain = scored.filter((s) => s.award === 'sotd');
for (const k of ['design', 'usability', 'creativity', 'content']) {
  const fitC = (sites) => best(grid(-3, 4, 0.01), sites.map((s) => ({ ...s, award: 'sotd', jury: { overall: s.jury[k] } })), (c, s) => s.critic[k] + c);
  const loo = sotdTrain.map((s) => Math.abs(s.critic[k] + fitC(sotdTrain.filter((x) => x !== s)) - s.jury[k]));
  const constLoo = sotdTrain.map((s) => Math.abs(mean(sotdTrain.filter((x) => x !== s).map((x) => x.jury[k])) - s.jury[k]));
  out.categories[k] = { offset: fitC(sotdTrain), looError: +mean(loo).toFixed(3), constantLooError: +mean(constLoo).toFixed(3) };
}

const fmt = (m) => `${String(m.meanError).padStart(6)} ${(m.within03 * 100).toFixed(0).padStart(6)}% ${(m.tierAccuracy * 100).toFixed(0).padStart(6)}% ${String(m.sotdError ?? '-').padStart(7)} ${String(m.spearman ?? '-').padStart(8)}`;
console.log(`\nLeave-one-out on the training set:\nmodel       error  <=0.3   tier    sotd  spearman`);
for (const [name, m] of Object.entries(out.train)) console.log(`${name.padEnd(9)} ${fmt(m)}`);
const p = out.params[out.chosen];
console.log(`\nchosen: ${out.chosen === 'line' ? `jury = ${p[0]} + ${p[1]} x critic` : `jury = critic + ${p}`} (the line is kept only if it beats the offset in leave-one-out)`);
console.log('\nPer category on Sites of the Day (critic + c vs the jury category):');
for (const [k, c] of Object.entries(out.categories)) console.log(`${k.padEnd(11)} c=${String(c.offset).padStart(5)}  LOO error ${c.looError}  (constant ${c.constantLooError})`);

if (testMode) {
  // Phase 4: once. A marker makes a second scoring of this test set refuse (ADR 0001 section 3).
  const marker = path.join(data, 'test-scored.json'); // one per test set, whatever the critic
  if (fs.existsSync(marker)) { console.error(`\nThe test set was already scored (${marker}). Another attempt needs a fresh test set.`); process.exit(1); }
  if (!args.includes('--once')) { console.error('\nScoring the test set is one-shot: pass --test --once.'); process.exit(1); }
  const test = withCritic(testSlugs);
  const absent = test.filter((s) => !s.critic).map((s) => s.slug);
  if (absent.length) { console.error(`\nMissing test critics: ${absent.join(', ')}`); process.exit(1); }
  const res = {};
  for (const name of ['constant', 'tags', out.chosen]) res[name] = metrics(test.map((s) => ({ site: s, est: models[name].predict(out.params[name], s) })), name === 'constant');
  out.test = res;
  fs.writeFileSync(marker, JSON.stringify({ scoredAt: new Date().toISOString(), result: res }, null, 2));
  console.log(`\nTest set (${test.length} sites, scored once):\nmodel       error  <=0.3   tier    sotd  spearman`);
  for (const [name, m] of Object.entries(res)) console.log(`${name.padEnd(9)} ${fmt(m)}`);
}
fs.writeFileSync(path.join(data, `fit-${path.relative(data, criticDir).replace(/[\\/]/g, '-')}${MEDIAN ? '-median' : ''}.json`), JSON.stringify(out, null, 2));
