#!/usr/bin/env node
// Reference-ladder A/B (ADR 0001, section 7): the packet brief plus a few training sites with their real result.
//   node tests/calibration/ladder.mjs [--data dir]
// Writes data/ladder/<slug>.brief.md for every training site: its own packet brief, then a "Reference ladder"
// section listing the anchors' home contact sheet and real Awwwards result. An anchor's own brief leaves it out,
// so no critic sees the result of the site it scores. Test sites get no ladder brief: the ladder ships only if
// it lowers the training leave-one-out error (fit.mjs --source ladder), and only then is it used on the test set.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const data = path.resolve(opt('data', path.join(here, 'data')));
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// Two per tier, from the training set only, spanning the top Site of the Day down to nominees, across niches
// and stacks (agency portfolio on Next.js, Webflow e-commerce, Astro art series, Webflow real estate, WordPress
// hotel, React portfolio).
export const ANCHORS = ['gil-huybrecht', 'aardvark-book-club', 'bulbs-series', 'rio-property', 'le-saint-georges', 'cartooneast-portfolio'];

const sample = read(path.join(data, 'sample.json'));
const sites = new Map(read(path.join(data, 'sites.json')).sites.map((s) => [s.slug, s]));
const split = new Map(sample.sites.map((s) => [s.slug, s.split]));
for (const a of ANCHORS) if (split.get(a) !== 'train') throw new Error(`anchor ${a} is not a training site`);

const result = (s) => s.award === 'sotd'
  ? `Site of the Day. Jury overall ${s.jury.overall} (Design ${s.jury.design}, Usability ${s.jury.usability}, Creativity ${s.jury.creativity}, Content ${s.jury.content}).`
  : s.award === 'hm' ? 'Honorable Mention. The jury placed it between 6.5 and 7.2 overall (no exact score is published).'
    : 'Nominated, never won an award. The jury placed it below 6.5 overall.';

function ladder(exclude) {
  const rows = ANCHORS.filter((a) => a !== exclude).map((a) => {
    const s = sites.get(a);
    return `- ${path.join(data, 'packet', a, 'home-view.jpg')}\n  ${s.title}: ${result(s)}`;
  });
  return `
Reference ladder: real Awwwards results for ${rows.length} other sites, to show where the jury's scale sits.
Open each home contact sheet below (you may open these files too, nothing else from those sites):
${rows.join('\n')}
Score the site in front of you on that same scale: a site that would win Site of the Day lands where those
do, one that would only be nominated lands where those do. The ladder is for the scale only. Every score
still cites this site's own evidence, and the rubric still decides what earns points.
`;
}

const out = path.join(data, 'ladder');
fs.mkdirSync(out, { recursive: true });
let n = 0;
for (const s of sample.sites.filter((x) => x.split === 'train')) {
  const brief = fs.readFileSync(path.join(data, 'packet', s.slug, 'brief.md'), 'utf8');
  const marker = '\n1. Open every contact sheet.';
  if (!brief.includes(marker)) throw new Error(`${s.slug}: packet brief layout changed`);
  fs.writeFileSync(path.join(out, `${s.slug}.brief.md`), brief.replace(marker, `${ladder(s.slug)}${marker}`));
  n++;
}
console.log(`${n} ladder briefs in ${out} (anchors: ${ANCHORS.join(', ')})`);
