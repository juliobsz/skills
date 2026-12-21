#!/usr/bin/env node
// Build the calibration dataset index from awwwards.com. Uses no model tokens.
//   node tests/calibration/scrape.mjs [--weeks 10] [--hm 60] [--nominees 60] [--settle 35] [--delay 1500] [--refresh]
// Jury scores are public only for Sites of the Day, so those carry the numbers: the jury and
// developer averages and every juror's vote. Honorable Mentions and nominees that never won
// carry only their award, as labels for the lower tiers. Awards land weeks after nomination
// (badges appear around day 28, a Site of the Day can come at day 41), so a nominee without a
// badge counts as "never won" only once it is --settle days old. Every site keeps its niche and
// technology tags for sampling. One request at a time with a pause between, site pages cached,
// as robots.txt allows (/sites/ and the /websites/ lists).
// Writes tests/calibration/data/sites.json and prints a summary: counts, tag spread, the score
// range, how close "always the average" already gets, and the jury's own noise.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const weeks = +opt('weeks', 10);
const maxHm = +opt('hm', 60);
const maxNominees = +opt('nominees', 60);
const settleDays = +opt('settle', 35);
const delay = +opt('delay', 1500);
const refresh = args.includes('--refresh');

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(here, 'data');
const cacheDir = path.join(dataDir, 'cache');
fs.mkdirSync(cacheDir, { recursive: true });

const BASE = 'https://www.awwwards.com';
const UA = 'juliobsz-skills-calibration/0.1 (+https://github.com/juliobsz/skills)';
const DAY = 86400000;
const now = Date.now();
const since = now - weeks * 7 * DAY;

// Awwwards mixes niche, style and technology in one tag list. Niche and technology are the
// axes to sample across; anything in neither list counts as style.
const NICHE = new Set(['Architecture', 'Art & Illustration', 'Business & Corporate', 'Culture & Education', 'Design Agencies',
  'E-Commerce', 'E-commerce', 'Events', 'Fashion', 'Film & TV', 'Food & Drink', 'Games & Entertainment', 'Health & Beauty',
  'Institutions', 'Magazine / Newspaper / Blog', 'Mobile & Apps', 'Music & Sound', 'Photography', 'Portfolio', 'Real Estate',
  'Restaurant & Hotel', 'Sports', 'Startups', 'Technology', 'Web & Interactive', 'Social Networks', 'Travel', 'Cars & Bikes',
  'Science', 'Nonprofit', 'Communication', 'Promo', 'Software', 'Finance', 'Crypto', 'Other']);
const TECH = new Set(['GSAP', 'Webflow', 'Three.js', 'WebGL', 'React', 'Next.js', 'Nuxt.js', 'Nuxt', 'Vue.js', 'Svelte', 'SvelteKit',
  'Astro', 'Framer', 'Framer Motion', 'Motion', 'WordPress', 'Wordpress', 'Shopify', 'Contentful', 'Sanity', 'Prismic', 'Storyblok',
  'Strapi', 'Craft CMS', 'DatoCMS', 'Hygraph', 'Directus', 'Payload', 'Kirby', 'Statamic', 'Ghost', 'Locomotive Scroll', 'Lenis',
  'Barba.js', 'Swup', 'Highway', 'Taxi.js', 'Matter.js', 'PixiJS', 'Pixi.js', 'Spline', 'Tailwind', 'Tailwind CSS', 'OGL', 'Rive',
  'Lottie', 'Gatsby', 'Laravel', 'Node.js', 'TypeScript', 'Typescript', 'JavaScript', 'Javascript', 'HTML5', 'CSS', 'CSS3', 'Blender',
  'Cinema 4D', 'Figma', 'Unity', 'Babylon.js', 'Remix', 'Angular', 'jQuery', 'Vite', 'Readymag', 'Wix', 'Squarespace', 'Tilda',
  'Cargo', 'Theatre.js', 'Curtains.js', 'Paper.js', 'p5.js', 'D3.js', 'SplitType', 'Anime.js', 'React Three Fiber', 'R3F', 'GLSL',
  'WebGPU', 'Unicorn Studio', 'Supabase', 'Firebase', 'PHP', 'Hydrogen', 'Vercel', 'Netlify', 'Shaders', 'Studio Freight']);

const TECH_LOWER = new Set([...TECH].map((t) => t.toLowerCase()));
const isTech = (t) => TECH_LOWER.has(t.toLowerCase());

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastRequest = 0;
async function get(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const wait = lastRequest + delay - Date.now();
    if (wait > 0) await sleep(wait);
    lastRequest = Date.now();
    try {
      const r = await fetch(url, { headers: { 'user-agent': UA } });
      if (r.status === 429 || r.status >= 500) { await sleep(delay * 4 * (attempt + 1)); continue; }
      if (!r.ok) return null;
      return await r.text();
    } catch { await sleep(delay * 2 * (attempt + 1)); }
  }
  return null;
}
async function sitePage(slug) {
  const file = path.join(cacheDir, `${slug}.html`);
  if (!refresh && fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  const html = await get(`${BASE}/sites/${slug}`);
  if (html) fs.writeFileSync(file, html);
  return html;
}

const unescape = (s) => s.replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const num = (s) => (s == null || s === '' ? null : +s);

// Cards on a /websites/<list>/ page: the collectable JSON holds slug, title, date and tags, and
// the card shows its award badges (budget-tag--hm, --sotd...).
function cards(html) {
  const out = [];
  const starts = [...html.matchAll(/<li class="[^"]*js-collectable[^"]*"[^>]*data-collectable-model-value="([^"]+)"/g)];
  for (const [i, m] of starts.entries()) {
    try {
      const j = JSON.parse(unescape(m[1]));
      const block = html.slice(m.index, starts[i + 1]?.index ?? m.index + 20000);
      const badges = [...new Set([...block.matchAll(/budget-tag--([a-z]+)/g)].map((b) => b[1]))];
      if (j.type === 'submission' && j.slug) out.push({ slug: j.slug, title: j.title, createdAt: j.createdAt * 1000, tags: j.tags || [], badges });
    } catch {}
  }
  return out;
}

// Walk a list newest first until a page is nearly all older than `from`. Not all of it: an
// awarded card carries its award date, so old nominations with recent awards turn up late.
async function list(name, from, maxPages) {
  const seen = new Map();
  for (let page = 1; page <= maxPages; page++) {
    const html = await get(`${BASE}/websites/${name}/${page > 1 ? `?page=${page}` : ''}`);
    const found = html ? cards(html) : [];
    if (!found.length) break;
    for (const c of found) if (c.createdAt >= from && !seen.has(c.slug)) seen.set(c.slug, c);
    process.stderr.write(`  ${name} page ${page}: ${found.length} cards, ${seen.size} in window\n`);
    if (found.filter((c) => c.createdAt < from).length >= found.length * 0.9) break;
  }
  return [...seen.values()];
}

// Every juror row inside one votes container: name, country and the integer votes, then the
// row's overall. The "Awwwards Users" row is a community aggregate, not a juror.
function jurors(segment, cols) {
  const out = [];
  for (const item of segment.split('list-jury-notes__item').slice(1)) {
    const who = item.match(/<strong>([^<]+)<\/strong><\/a><span class="list-jury-notes__from"> from <strong>([^<]+)<\/strong>/);
    if (!who) continue;
    const scores = [...item.matchAll(/grid-score__item(?: grid-score__item--total)?">\s*([\d.]+)\s*</g)].map((m) => +m[1]);
    if (scores.length !== cols) continue;
    out.push({ name: unescape(who[1]), country: unescape(who[2]), votes: scores.slice(0, -1), overall: scores[cols - 1] });
  }
  return out;
}

function parseSite(slug, html) {
  const heading = html.match(/<h2 class="text-default">\s*([^<]+?)\s*-\s*([A-Z][a-z]{2} \d{1,2}, \d{4})\s*<\/h2>/);
  const status = heading ? heading[1].trim() : null;
  const award = { 'Site of the Day': 'sotd', 'Honorable Mention': 'hm', 'Nominee': 'nominee', 'Site of the Month': 'sotm', 'Site of the Year': 'soty' }[status] || (status ? status.toLowerCase() : null);
  const date = heading ? new Date(`${heading[2]} UTC`) : null;
  const model = html.match(/data-collectable-model-value="([^"]+)"/);
  let tags = [];
  let title = slug;
  try { const j = JSON.parse(unescape(model[1])); tags = j.tags || []; title = j.title || slug; } catch {}
  // Attribute values can hold ">" (data-action="click->visit-count#count"): skip quoted values whole.
  const url = (html.match(/<h1 class="heading-1[^"]*">\s*<a href="([^"]+)"/) || html.match(/href="([^"]+)"(?:[^>"]|"[^"]*")*>\s*Visit Site/) || [])[1] || null;

  const site = {
    slug, title, url, page: `${BASE}/sites/${slug}`, award, status, awardDate: date ? date.toISOString().slice(0, 10) : null,
    ageDays: date ? Math.floor((now - date.getTime()) / DAY) : null,
    niche: tags.filter((t) => NICHE.has(t)), tech: tags.filter(isTech), style: tags.filter((t) => !NICHE.has(t) && !isTech(t)),
    jury: null, dev: null,
  };
  // Jury: the averages above the votes, then the jurors in the jury tab only (the community tab
  // follows it).
  const juryAt = html.indexOf('id="jury_votes"');
  if (juryAt > -1) {
    const overall = html.match(/[A-Z]{3,4}\s*\/\s*SCORE\s*<span[^>]*>\s*→\s*([\d.]+)/);
    const head = html.slice(html.lastIndexOf('c-heading-score', juryAt), juryAt);
    const notes = [...head.matchAll(/data-note="([\d.]+)"/g)].map((m) => +m[1]);
    const end = html.indexOf('id="user_votes"', juryAt);
    const list = jurors(html.slice(juryAt, end > -1 ? end : juryAt + 80000), 5);
    site.jury = {
      overall: num(overall?.[1]), design: notes[0] ?? null, usability: notes[1] ?? null, creativity: notes[2] ?? null, content: notes[3] ?? null,
      jurors: list.map((j) => ({ name: j.name, country: j.country, design: j.votes[0], usability: j.votes[1], creativity: j.votes[2], content: j.votes[3], overall: j.overall })),
    };
  }
  const devAt = html.indexOf('DEV AWARD');
  if (devAt > -1) {
    const seg = html.slice(devAt, devAt + 60000);
    const overall = seg.match(/→\s*([\d.]+)/);
    const notes = [...seg.matchAll(/data-note="([\d.]+)"/g)].slice(0, 6).map((m) => +m[1]);
    const keys = ['semantics', 'animations', 'accessibility', 'wpo', 'responsive', 'markup'];
    site.dev = {
      overall: num(overall?.[1]), ...Object.fromEntries(keys.map((k, i) => [k, notes[i] ?? null])),
      jurors: jurors(seg, 7).map((j) => ({ name: j.name, country: j.country, ...Object.fromEntries(keys.map((k, i) => [k, j.votes[i]])), overall: j.overall })),
    };
  }
  return site;
}

// Every k-th item by date, so a sample spreads across the whole window.
const spread = (items, n) => {
  if (items.length <= n) return items;
  const sorted = [...items].sort((a, b) => a.createdAt - b.createdAt);
  return Array.from({ length: n }, (_, i) => sorted[Math.floor((i * sorted.length) / n)]);
};

console.error(`Lists from ${new Date(since).toISOString().slice(0, 10)} (${weeks} weeks):`);
// Every submission passes through the nominees list, and its card shows what it won. Honorable
// Mentions and sites that never won both come from there; Sites of the Day from their own list.
const sotdCards = await list('sites_of_the_day', since, 12);
const sotdSlugs = new Set(sotdCards.map((c) => c.slug));
const nominated = (await list('nominees', since, 80)).filter((c) => !sotdSlugs.has(c.slug) && !c.badges.includes('sotd'));
const hmCards = nominated.filter((c) => c.badges.includes('hm'));
const nomineeCards = nominated.filter((c) => !c.badges.length && now - c.createdAt >= settleDays * DAY);
const picks = [...sotdCards, ...spread(hmCards, maxHm), ...spread(nomineeCards, maxNominees)];
console.error(`Pages: ${sotdCards.length} Sites of the Day, ${Math.min(maxHm, hmCards.length)} of ${hmCards.length} Honorable Mentions, ${Math.min(maxNominees, nomineeCards.length)} of ${nomineeCards.length} settled nominees`);

const sites = [];
for (const [i, c] of picks.entries()) {
  const html = await sitePage(c.slug);
  if (!html) { console.error(`  skip ${c.slug}: no page`); continue; }
  const s = parseSite(c.slug, html);
  sites.push(s);
  if ((i + 1) % 20 === 0) console.error(`  ${i + 1}/${picks.length} pages`);
}
fs.writeFileSync(path.join(dataDir, 'sites.json'), JSON.stringify({ scrapedAt: new Date(now).toISOString(), weeks, settleDays, sites }, null, 2));

// Summary
const round = (x, d = 2) => (x == null || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const tally = (arr) => Object.entries(arr.reduce((t, x) => ((t[x] = (t[x] || 0) + 1), t), {})).sort((a, b) => b[1] - a[1]);
// "Always the average", scored fairly: each site is predicted with the mean of the others.
const looMae = (a) => mean(a.map((x, i) => Math.abs(x - mean(a.filter((_, j) => j !== i)))));

const byAward = tally(sites.map((s) => s.award || 'unknown'));
const scored = sites.filter((s) => s.jury?.overall != null);
console.log(`\n${sites.length} sites: ${byAward.map(([k, n]) => `${n} ${k}`).join(', ')}`);
console.log(`niche: ${tally(sites.flatMap((s) => s.niche)).slice(0, 14).map(([k, n]) => `${k} ${n}`).join(', ')}`);
console.log(`tech: ${tally(sites.flatMap((s) => s.tech)).slice(0, 14).map(([k, n]) => `${k} ${n}`).join(', ')}`);
console.log(`no niche tag: ${sites.filter((s) => !s.niche.length).length} sites`);
console.log(`style (check for niche or tech names to add): ${tally(sites.flatMap((s) => s.style)).slice(0, 25).map(([k, n]) => `${k} ${n}`).join(', ')}`);
if (scored.length > 2) {
  console.log(`\nSites of the Day with jury scores: ${scored.length}`);
  for (const k of ['overall', 'design', 'usability', 'creativity', 'content']) {
    const v = scored.map((s) => s.jury[k]).filter((x) => x != null);
    console.log(`  ${k.padEnd(10)} range ${Math.min(...v)} to ${Math.max(...v)}, mean ${round(mean(v))}, SD ${round(sd(v))}, "always the average" is off by ${round(looMae(v))} on average`);
  }
  const dev = scored.map((s) => s.dev?.overall).filter((x) => x != null);
  if (dev.length > 2) console.log(`  dev        range ${Math.min(...dev)} to ${Math.max(...dev)}, mean ${round(mean(dev))}, SD ${round(sd(dev))}, "always the average" is off by ${round(looMae(dev))}`);
  const noise = scored.filter((s) => s.jury.jurors.length > 2).map((s) => sd(s.jury.jurors.map((j) => j.overall)) / Math.sqrt(s.jury.jurors.length));
  const counts = scored.map((s) => s.jury.jurors.length);
  console.log(`  jurors per site ${Math.min(...counts)} to ${Math.max(...counts)}; the published average is uncertain by about ${round(mean(noise))} (standard error, mean over sites)`);
  const gap = scored.filter((s) => s.jury.jurors.length).map((s) => s.jury.overall - mean(s.jury.jurors.map((j) => j.overall)));
  console.log(`  published overall minus the plain mean of juror overalls: ${round(mean(gap))} on average (range ${round(Math.min(...gap))} to ${round(Math.max(...gap))})`);
  const sevens = scored.flatMap((s) => s.jury.jurors.flatMap((j) => [j.design, j.usability, j.creativity, j.content]));
  console.log(`  share of category votes that are exactly 7: ${round(sevens.filter((x) => x === 7).length / sevens.length * 100, 0)}%, votes seen: ${tally(sevens.map(String)).map(([k, n]) => `${k}:${n}`).join(' ')}`);
}
console.log(`\nwrote ${path.relative(process.cwd(), path.join(dataDir, 'sites.json'))}`);
