#!/usr/bin/env node
// Generated from jury/scripts/shoot.mjs by tests/_gen/build.py; edit there, not here.
// Visual QA: screenshots a running site the way a visitor experiences it (any framework).
//   node shoot.mjs <url> [--out .shots] [--steps 6] [--nav] [--crawl] [--max 8] [--budget 600] [--tabs 12] [--hovers 8] [--no-throttle]
// Per page: desktop frames (the first screen once it is still, then scroll steps), mobile frames
// on a throttled mid-range phone (4x CPU, slow 4G), reduced-motion frames, keyboard-focus frames,
// rest/hover pairs per pointer target, page-transition frames (--nav clicks an internal link), plus
// report.json with console errors, failed requests, LCP/CLS, FPS, layout metrics, axe-core
// violations, the tab order, how each hover target reacts, whether anything moves at rest, and
// when the first screen stopped changing (an intro without a #loader is waited out, up to a cap).
// It uses the real GPU when the machine has one (report.gpu, softwareGpu), and clicks one accept
// button on an age gate or consent banner once the intro has settled, after a *-00-gate frame (report.dismissed).
// The hover pass adds about 3 s per target; --hovers 0 skips the targets (idle check still runs).
// --crawl shoots one page of every type, in the start URL's language, into <out>/<page>/ and writes
// summary.json after every page. Legal, account, feed and platform URLs are skipped, links in the
// header and nav come first, the 404 is shot second. A site whose server HTML has few links (JS-rendered,
// or it refuses a plain fetch) is read in the browser instead; summary.json marks it with pickedBy.
// --budget <s> (default 600) is the time after which no new page type is started (the 404 still
// is); the skipped ones are listed in summary.json.
// Read every PNG it writes.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { launch } from './browser.mjs';

const args = process.argv.slice(2);
const valued = ['--out', '--steps', '--max', '--budget', '--tabs', '--hovers'];
const url = args.find((a, i) => !a.startsWith('--') && !valued.includes(args[i - 1]));
if (!url) { console.error('usage: node shoot.mjs <url> [--out dir] [--steps n] [--nav] [--crawl] [--max n] [--budget s] [--tabs n] [--hovers n] [--no-throttle]'); process.exit(1); }
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const outRoot = path.resolve(opt('out', '.shots'));
const steps = parseInt(opt('steps', '6'), 10);
const tabs = parseInt(opt('tabs', '12'), 10);
const hovers = parseInt(opt('hovers', '8'), 10);
const nav = args.includes('--nav');
const crawl = args.includes('--crawl');
const throttle = !args.includes('--no-throttle');

// axe-core from the project, else a pinned CDN copy checked against its hash (the same file as in
// the npm tarball), so runs are reproducible and a changed file is never run; without either the
// a11y pass is skipped. To bump: new version, and the sha384 of its axe.min.js.
const AXE_CDN = { url: 'https://cdn.jsdelivr.net/npm/axe-core@4.14.0/axe.min.js', sha384: 'lFUXB8tI4BaTE1bqxH9eeAXON2NH1qsdAhs7S5L++nUNP5QOy+hwr0C3TYEJUEl0' };
async function loadAxe() {
  try { return fs.readFileSync(createRequire(path.join(process.cwd(), 'noop.js')).resolve('axe-core/axe.min.js'), 'utf8'); } catch {}
  try {
    const r = await fetch(AXE_CDN.url);
    if (!r.ok) return null;
    const body = Buffer.from(await r.arrayBuffer());
    if (crypto.createHash('sha384').update(body).digest('base64') === AXE_CDN.sha384) return body.toString('utf8');
    console.error(`axe-core from ${AXE_CDN.url} does not match its pinned hash; skipping the a11y pass`);
  } catch {}
  return null;
}

// A leading locale segment (en, fr, pt-br, zh-hans): a known ISO 639-1 code, so /ai and /3d stay
// sections. The region is 2 letters or a 4-letter script, so /no-way is not Norwegian.
const LANGS = new Set('af ar az bg bn bs ca cs cy da de el en eo es et eu fa fi fr ga gl he hi hr hu hy id it ja ka kk ko lb lt lv mk mn ms nb nl nn no pl pt ro ru sk sl sq sr sv sw ta th tl tr uk ur uz vi zh'.split(' '));
const localeOf = (seg) => { const m = /^([a-z]{2})(?:[-_](?:[a-z]{2}|[a-z]{4}))?$/i.exec(seg || ''); return m && LANGS.has(m[1].toLowerCase()) ? m[1].toLowerCase() : null; };
// Pages no juror opens first: legal and policy, accounts, feeds, platform endpoints.
const JUNK = /(^|[/_-])(privacy|privacidad|privacidade|confidentialite|datenschutz|cookies?|terms|tos|conditions|cgu|cgv|gdpr|legal|legale|legales|imprint|impressum|agb|colophon|policy|policies|disclaimer|login|log-in|signin|sign-in|signup|sign-up|register|accounts?|logout|password|unsubscribe|feed|rss|sitemap|admin|wp-admin|wp-json|wp-login|cdn-cgi)($|[/_.-])/i;

// The page type of a path: its one segment, or `<first>-item` for a deeper path. A trailing year is
// dropped (archives-2025, /archives/2025 are both "archives"); other numbers stay.
const typeOf = (segs) => {
  const s = segs.map((x) => x.replace(/(^|-)(19|20)\d\d$/, '')).filter(Boolean);
  return s.length ? (s.length === 1 ? s[0] : `${s[0]}-item`) : null;
};

// One representative URL per page type, in the start URL's language: home, each top-level page,
// one item per collection (/work/a and /work/b are both "work-item"), plus a missing URL for the
// 404 (second, so a time budget can't squeeze it out). Links in <header>/<nav> come first, so the
// main sections win the page budget over footer links. A locale start URL skips unprefixed links,
// unless that leaves fewer than 3 page types: then the skipped ones are used (/en home, flat pages).
// The links come from the server HTML. When that leaves fewer than 3 types besides home (a JS-rendered
// site has no links there, some sites refuse a plain fetch), the live DOM in `browser` is read instead.
async function pickPages(start, max, browser) {
  let origin = new URL(start).origin;
  let lang = localeOf(new URL(start).pathname.split('/')[1]);
  const types = new Map([['home', new URL(start).href]]);
  const queue = [new URL(start).href];
  const seen = new Set(queue);
  const spare = []; // unprefixed [type, href] skipped on a locale start URL, the fallback
  const fresh = []; // hrefs of the types added by the rendered pass, which visits them
  const take = (hrefs, base) => {
    for (const h of hrefs) {
      let next;
      try { next = new URL(h, base); } catch { continue; }
      next.hash = ''; next.search = '';
      if (next.origin !== origin || seen.has(next.href) || /\.(?!html?$)[a-z0-9]{2,5}$/i.test(next.pathname) || JUNK.test(next.pathname)) continue;
      seen.add(next.href);
      const segs = next.pathname.split('/').filter(Boolean);
      const loc = localeOf(segs[0]);
      if (loc !== lang) { // another language, or (no locale on the start URL) any prefixed one
        const t = lang && !loc && typeOf(segs);
        if (t) spare.push([t, next.href]);
        continue;
      }
      const type = typeOf(loc ? segs.slice(1) : segs);
      if (!type || type === '404') continue; // the 404 is shot from a missing URL already
      if (!types.has(type) && types.size < max) { types.set(type, next.href); fresh.push(next.href); }
      queue.push(next.href);
    }
  };
  const useSpare = () => { if (types.size < 4) for (const [t, h] of spare) if (!types.has(t) && types.size < max) types.set(t, h); };
  let known = false; // origin and language confirmed by a page that answered
  for (let fetched = 0; queue.length && fetched < 30 && types.size < max; fetched++) {
    const u = queue.shift();
    let html = '';
    let base = u;
    try {
      const r = await fetch(u, { signal: AbortSignal.timeout(15000) });
      if (!r.ok || !(r.headers.get('content-type') || '').includes('html')) continue;
      html = await r.text();
      base = r.url || u;
      if (!fetched) { origin = new URL(base).origin; lang = localeOf(new URL(base).pathname.split('/')[1]); known = true; } // / may redirect to www or /en
    } catch { continue; }
    const head = (html.match(/<(header|nav)\b[\s\S]*?<\/\1>/gi) || []).join('\n');
    take([...(head + '\n' + html).matchAll(/<a\b[^>]*\shref=["']([^"'#]+)[^"']*["']/gi)].map((m) => m[1].replace(/&amp;/g, '&')), base);
  }
  // the unprefixed fallback waits for the rendered pass: a locale site's own-language nav is often drawn by JS
  const htmlTypes = types.size - 1;
  let pickedBy = 'html';
  if (types.size < 4 && browser) {
    pickedBy = 'browser';
    const t0 = Date.now();
    const left = (cap) => Math.max(1000, Math.min(cap, 90000 - (Date.now() - t0)));
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await ctx.newPage();
      fresh.length = 0;
      // The start URL, then up to 3 of the pages it led to, or else the ones already found (/work -> /work/x), 90 s in all.
      for (let i = -1; i < Math.min(fresh.length, 3) && types.size < max && Date.now() - t0 < 90000; i++) {
        try {
          await page.goto(i < 0 ? start : fresh[i], { waitUntil: 'domcontentloaded', timeout: left(30000) });
          await page.waitForLoadState('load', { timeout: left(15000) }).catch(() => {});
          // An intro or loader can hide the nav: wait until the link count stops growing (0 keeps waiting).
          const count = () => page.evaluate(() => document.querySelectorAll('a[href]:not([href^="#"])').length).catch(() => 0);
          const linksGrow = async () => {
            for (let n = -1, same = 0, w = Date.now(); Date.now() - w < left(8000) && same < 3; await page.waitForTimeout(500)) {
              const c = await count();
              same = c > 0 && c === n ? same + 1 : 0;
              n = c;
            }
          };
          await linksGrow();
          if (i < 0 && await dismiss(page, left(3000))) await linksGrow(); // an age gate or consent banner can hide the nav too
          const base = page.url();
          // a client-side redirect (/ -> /en, or to www) decides the language when the server HTML gave nothing to go on
          if (i < 0 && (!known || types.size === 1)) {
            const now = localeOf(new URL(base).pathname.split('/')[1]);
            if (now !== lang) spare.length = 0;
            origin = new URL(base).origin; lang = now; known = true;
          }
          take(await page.evaluate(() => {
            const hrefs = (sel) => [...document.querySelectorAll(sel)].map((a) => a.getAttribute('href')).filter((h) => h && !/^(#|javascript:|mailto:|tel:)/i.test(h));
            return [...hrefs('header a[href], nav a[href]'), ...hrefs('a[href]')];
          }), base);
          // nothing new on the start page: open the pages the server HTML found, whose items may be drawn by JS (/work -> /work/x)
          if (i < 0 && !fresh.length) fresh.push(...[...types.values()].slice(1));
        } catch {}
      }
    } finally { await ctx.close().catch(() => {}); }
  }
  useSpare();
  console.error(`picked ${types.size - 1} page types besides home: ${pickedBy === 'html' ? 'server HTML' : `server HTML ${htmlTypes}, rendered DOM ${types.size - 1 - htmlTypes} more`}`);
  const [home, ...rest] = [...types];
  return [{ name: 'home', url: home[1], pickedBy }, ...[['404', new URL(`/__shoot-missing-page-${Date.now()}`, origin).href], ...rest].map(([name, href]) => ({ name: name.replace(/[^a-z0-9-]/gi, '_'), url: href }))];
}

// Runs before any page script: records LCP (and its element), load-time CLS, and whether the
// page has a #loader at all (one that removes itself early would otherwise go unseen).
const vitalsInit = () => {
  window.__vitals = { lcpMs: null, lcpElement: null, cls: 0, hadLoader: false };
  document.addEventListener('DOMContentLoaded', () => { window.__vitals.hadLoader = !!document.getElementById('loader'); });
  const describe = (e) => !e ? null : e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/)[0] : '');
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) { window.__vitals.lcpMs = Math.round(e.startTime); window.__vitals.lcpElement = describe(e.element) || e.url || null; } }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__vitals.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  } catch {}
};
const vitals = (page) => page.evaluate(() => {
  const { hadLoader, ...v } = window.__vitals;
  return { ...v, cls: Math.round(v.cls * 1000) / 1000 };
});
// a page that redirects itself (a 404 sent home) destroys the context under the first look: look again once it landed
const hadLoader = (page) => {
  const look = () => page.evaluate(() => !!window.__vitals?.hadLoader || !!document.getElementById('loader'));
  return look().catch(() => page.waitForTimeout(800).then(look));
};

// Opens a page the way a visitor meets it: as soon as the HTML is parsed, then up to `cap` ms
// for the load event. A heavy page on the throttled phone can take longer than any timeout to
// fire load, while visitors already see it. Returns ms from `t0` to load, or null if it never came.
async function open(page, url, t0, cap = 30000) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  return page.waitForLoadState('load', { timeout: cap }).then(() => Date.now() - t0, () => null);
}

// Every screenshot goes through here. Playwright's own waits for web fonts and a stable frame,
// which a heavy WebGL page may never give; after 10 s a raw CDP capture takes the frame instead (it
// waits for nothing, and drops `mask`, so a masked cursor follower may show). `shots.fallbacks` counts them.
const shots = { fallbacks: 0 };
async function snap(page, opts = {}) {
  try { return await page.screenshot({ ...opts, timeout: 10000 }); } catch (e) { if (e.name !== 'TimeoutError') throw e; }
  let timer, cdp;
  try {
    const { data } = await Promise.race([
      (async () => {
        cdp = await page.context().newCDPSession(page);
        // CDP clips are in document coordinates, Playwright's in viewport ones: add the scroll offset.
        const { pageX = 0, pageY = 0 } = opts.clip ? (await cdp.send('Page.getLayoutMetrics')).cssVisualViewport : {};
        return cdp.send('Page.captureScreenshot', { format: 'png', ...(opts.clip && { clip: { ...opts.clip, x: opts.clip.x + pageX, y: opts.clip.y + pageY, scale: 1 } }) });
      })(),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('CDP screenshot: timeout 15000ms exceeded')), 15000); }),
    ]);
    const buf = Buffer.from(data, 'base64');
    if (opts.path) fs.writeFileSync(opts.path, buf);
    shots.fallbacks++;
    return buf;
  } finally {
    clearTimeout(timer);
    await cdp?.detach().catch(() => {});
  }
}

// A loader is any #loader element; it is done when removed or hidden.
const loaderGone = () => { const l = document.getElementById('loader'); if (!l || l.hidden) return true; const cs = getComputedStyle(l); return cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0; };

// Fraction of pixels that differ between two PNG buffers, decoded on a blank `scratch` page (no
// CSP). `r` limits the comparison to a region of the images (x, y, width, height in image pixels).
const pxDiff = (scratch, a, b, r = null) => scratch.evaluate(async ([a, b, r]) => {
  const read = async (s) => {
    const img = new Image();
    img.src = `data:image/png;base64,${s}`;
    await img.decode();
    const c = new OffscreenCanvas(img.width, img.height);
    const x = c.getContext('2d');
    x.drawImage(img, 0, 0);
    const { x: rx, y: ry, width: rw, height: rh } = r || { x: 0, y: 0, width: img.width, height: img.height };
    return x.getImageData(rx, ry, Math.max(1, rw), Math.max(1, rh)).data;
  };
  const [A, B] = await Promise.all([read(a), read(b)]);
  if (A.length !== B.length) return 1;
  let n = 0;
  for (let i = 0; i < A.length; i += 4) if (Math.abs(A[i] - B[i]) + Math.abs(A[i + 1] - B[i + 1]) + Math.abs(A[i + 2] - B[i + 2]) > 40) n++;
  return n / (A.length / 4);
}, [a.toString('base64'), b.toString('base64'), r]);

// Waits at least `min` ms, then until the screen stops changing, for at most `max` ms more. Sites
// without a #loader (most sites not built on the engine) often run an intro that a fixed wait
// would shoot mid-animation. Small ambient motion (particles, a slow shader) counts as settled.
// Still means three checks in a row (about 1.2 s) within 1% of the frame that began the run:
// intros pause between steps, and a single still pair mistook a pause for the end.
// Returns `settledMs`, the ms from `t0` by which the screen was still (null if it never was), and
// `changing`, whether it was still changing once `min` had passed.
async function settle(page, t0, min, max) {
  await page.waitForTimeout(min);
  const scratch = await page.context().newPage();
  try {
    const end = Date.now() + max;
    let base = await snap(page);
    let since = Date.now();
    let still = 0;
    let changing = false;
    while (Date.now() < end) {
      await page.waitForTimeout(400);
      const next = await snap(page);
      if (await pxDiff(scratch, base, next) < 0.01) {
        if (++still >= 3) return { settledMs: since - t0, changing };
      } else {
        changing = true;
        still = 0;
        base = next;
        since = Date.now();
      }
    }
    return { settledMs: null, changing };
  } finally {
    await scratch.close();
  }
}
// Jurors click through an age gate or a cookie banner, so the evidence does too: ONE visible button, link
// or button-like element (a div with a pointer cursor or a btn/action class, a web component whose shadow root holds a
// button) inside an overlay (dialog, aria-modal, a fixed/sticky box over the viewport, a consent container, or
// any fixed/sticky box that mentions cookies, consent or privacy) whose label is a strict accept ("yes", "enter",
// "enter without sound", "accept all", "I am 18"...). Open shadow roots are searched, nested ones too. Never
// another origin, never "no", "reject" or "settings". Returns {label, gone} for the label clicked, or null; waits (up to 3 s) for the overlay to go (gone: it did; false: the click did nothing yet, e.g. a button still fading in).
const ACCEPT = /^(?:(?:yes,? )?(?:(?:i am|i'm) )?(?:over |of )?(?:18|legal age)(?: years old| or older)?|yes|enter(?: (?:the )?(?:site|website|experience)| with(?:out)? sound)?|continue(?: with(?:out)? sound)?|(?:turn )?sound (?:on|off)|(?:with|without) sound|accept(?: all)?(?: cookies)?|allow all(?: cookies)?|(?:i )?agree|i accept|got it|ok(?:ay)?(?: for me)?|oui|entr(?:er|ar)(?: (?:avec|sans|con|sin|com|sem)(?: le)? (?:son|sonido|som))?|(?:tout )?accepter|ja|(?:alle )?akzeptieren|s[iíì]|aceptar(?: todos?)?|sim|aceitar(?: tudo| todos)?|accetta(?: tutt[io])?)$/i;
async function dismiss(page, patience = 0, before = null) {
  const find = () => page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const vw = innerWidth, vh = innerHeight;
    const up = (n) => n.assignedSlot || n.parentElement || n.getRootNode().host || null; // the flat tree: into a slot, out of a shadow root
    const all = (root, out = []) => { for (const e of root.querySelectorAll('*')) { out.push(e); if (e.shadowRoot) all(e.shadowRoot, out); } return out; };
    // Visible and clickable: inside the viewport and the topmost thing at its center (asked of its own root, so a
    // shadow root answers; what sits above it from outside comes back as is). Its own opacity is
    // ignored (sites draw the gate in WebGL over invisible DOM buttons); the overlay's alpha must be real.
    const shown = (e) => {
      const r = e.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || getComputedStyle(e).visibility === 'hidden' || r.left < 0 || r.right > vw || r.top < 0 || r.bottom > vh) return false;
      const h = e.getRootNode().elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!h && (h === e || e.contains(h));
    };
    const ups = (n) => { const a = []; for (; n && a.length < 500; n = up(n)) a.push(n); return a; }; // capped: a walk never loops
    const alpha = (n) => ups(n).reduce((a, m) => a * +getComputedStyle(m).opacity, 1);
    const within = (n, sel) => ups(n).some((m) => m.matches(sel));
    const overlayOf = (e) => {
      for (const n of ups(e)) {
        if (n === document.body || n === document.documentElement) break;
        if (n.matches('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]') || /onetrust|cookiebot|cookie|consent|age-?gate/i.test(`${n.id} ${n.getAttribute('class') || ''}`)) return n;
        const pos = getComputedStyle(n).position;
        if ((pos === 'fixed' || pos === 'sticky') && !within(n, 'header, nav')) {
          const r = n.getBoundingClientRect();
          if (r.width * r.height >= vw * vh * 0.25 || (r.width >= vw * 0.6 && r.height >= vh * 0.1) || /cookies?|consent|privacy/i.test((n.innerText || '').slice(0, 2000))) return n;
        }
      }
      return null;
    };
    const els = all(document.body);
    for (const n of els) { n.removeAttribute('data-qa-dismiss'); n.removeAttribute('data-qa-overlay'); }
    const native = 'button, a[href], [role="button"], input[type="button"], input[type="submit"]';
    for (const e of els) {
      if ((e.textContent || e.value || e.getAttribute('aria-label') || '').length > 40) continue;
      if (!e.matches(native) && !e.shadowRoot?.querySelector(native) && !/btn|button|action|cta/i.test(e.getAttribute('class') || '') && !e.hasAttribute('onclick') && getComputedStyle(e).cursor !== 'pointer') continue;
      // a roll-over effect stacks the label twice ("ENTER WITH SOUND ENTER WITH SOUND")
      const label = (e.innerText || e.value || e.getAttribute('aria-label') || e.textContent || '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/^(.+) \1$/i, '$1');
      if (!re.test(label) || !shown(e)) continue;
      // "-18", "< 18" or "under 18" is the decline button of an age gate, even though "18" alone is an accept
      if (/^\s*(?:[-–−<≤]|under\b|below\b|moins\b|menos\b|unter\b)/i.test(e.innerText || e.value || e.getAttribute('aria-label') || e.textContent || '')) continue;
      if (ups(e).some((m) => m.matches?.(':disabled, [aria-disabled="true"]'))) continue;
      // the link it sits in or holds (a <span> label inside an off-site <a> is that link)
      const a = ups(e).find((m) => m.matches?.('a[href]')) || e.querySelector('a[href]') || e.shadowRoot?.querySelector('a[href]');
      if (a && (a.target === '_blank' || (!/^javascript:/i.test(a.getAttribute('href')) && new URL(a.href, location.href).origin !== location.origin))) continue;
      const ov = overlayOf(e);
      if (!ov || alpha(ov) < 0.05) continue;
      e.setAttribute('data-qa-dismiss', '');
      ov.setAttribute('data-qa-overlay', '');
      return label;
    }
    return null;
  }, ACCEPT.source);
  const end = Date.now() + patience;
  let label = await find().catch(() => null);
  while (!label && Date.now() < end) { await page.waitForTimeout(250); label = await find().catch(() => null); }
  if (!label) return null;
  await before?.(); // the gate frame, taken before it is clicked
  try { await page.locator('[data-qa-dismiss]').first().click({ timeout: 3000 }); } catch { return null; }
  const gone = await page.waitForFunction(() => {
    const seek = (root) => { for (const e of root.querySelectorAll('*')) { if (e.hasAttribute('data-qa-overlay')) return e; const m = e.shadowRoot && seek(e.shadowRoot); if (m) return m; } return null; };
    const o = seek(document);
    if (!o) return true;
    const cs = getComputedStyle(o), r = o.getBoundingClientRect();
    return cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05 || r.width === 0 || r.height === 0 || r.bottom <= 0 || r.top >= innerHeight;
  }, null, { timeout: 3000 }).then(() => true, () => false);
  return { label, gone };
}
// Is a full-screen cover still up? Names its box (tag#id.class) when the topmost thing at the viewport centre (through open shadow roots)
// sits in a fixed/sticky box, or an absolute one placed against the page, that covers >= 90% of the viewport.
// A canvas or video as that topmost thing is a hero layer under the content, not a cover (a WebGL gate that matters
// has a button above it, and dismiss() finds that). An ordinary absolute hero is positioned inside a section, so
// it is no cover either. The name lets the phone tell a cover from the same box the desktop ended on, which is the
// site's own screen (a fixed stage, a "desktop only" splash) and never goes away.
const covered = (page) => page.evaluate(() => {
  const x = innerWidth / 2, y = innerHeight / 2;
  let t = document.elementFromPoint(x, y);
  for (let s, i = 0; i < 20 && t?.shadowRoot && (s = t.shadowRoot.elementFromPoint(x, y)) && s !== t; i++) t = s;
  if (!t || /^(?:canvas|video)$/i.test(t.localName)) return null;
  const up = (n) => n.assignedSlot || n.parentElement || n.getRootNode().host || null;
  const ups = (n) => { const a = []; for (; n && a.length < 500; n = up(n)) a.push(n); return a; };
  for (const n of ups(t)) {
    if (n === document.body || n === document.documentElement) break;
    const pos = getComputedStyle(n).position;
    if (!(pos === 'fixed' || pos === 'sticky' || (pos === 'absolute' && (!n.offsetParent || n.offsetParent === document.body)))) continue;
    const r = n.getBoundingClientRect();
    if (Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) < innerWidth * innerHeight * 0.9) continue;
    const a = ups(n).reduce((o, m) => o * +getComputedStyle(m).opacity, 1); // a faded-out layer left in place is no cover (the box's own opacity: what is inside it may be animating in)
    if (a >= 0.05) return `${n.localName}#${n.id}.${n.getAttribute('class') || ''}`.slice(0, 120);
  }
  return null;
});
// Wheel-scroll like a person so smooth-scroll libraries see real input.
const wheelTo = async (page, y) => {
  for (let i = 0; i < 80; i++) {
    const cur = await page.evaluate(() => scrollY);
    const d = y - cur;
    if (Math.abs(d) < 8) break;
    await page.mouse.wheel(0, Math.max(-900, Math.min(900, d)));
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(1300); // let reveals finish
};
const metrics = (page) => page.evaluate(() => {
  const de = document.documentElement;
  const overflowX = de.scrollWidth > innerWidth + 1;
  const offenders = overflowX
    ? [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(0, 5).map((e) => e.tagName.toLowerCase() + (e.className && typeof e.className === 'string' ? '.' + e.className.split(' ').join('.') : ''))
    : [];
  const h1 = [...document.querySelectorAll('h1')].map((h) => h.innerText.trim().slice(0, 60));
  const small = [...document.querySelectorAll('a, button, [role="button"]')].filter((e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && (r.width < 24 || r.height < 24);
  }).slice(0, 8).map((e) => `${(e.innerText || e.getAttribute('aria-label') || e.tagName).trim().slice(0, 24)} ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`);
  // GL planes render on a canvas UNDER the content: an opaque background on the element or any
  // ancestor inside <main> hides the plane completely (shows up as empty boxes).
  const glHidden = de.classList.contains('gl-on') ? [...document.querySelectorAll('[data-gl]')].map((el) => {
    for (let n = el; n && n.tagName !== 'MAIN' && n !== document.body; n = n.parentElement) {
      const cs = getComputedStyle(n);
      const a = cs.backgroundColor.match(/[\d.]+/g);
      const opaque = (a && (a.length < 4 ? true : +a[3] > 0.05) && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') || cs.backgroundImage !== 'none';
      if (opaque) return `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''} covered by ${n === el ? 'itself' : n.tagName.toLowerCase() + (n.className ? '.' + String(n.className).split(' ')[0] : '')}`;
    }
    return null;
  }).filter(Boolean).slice(0, 6) : [];
  return { height: de.scrollHeight, overflowX, offenders, h1, smallTargets: small, glHidden, title: document.title, glOn: de.classList.contains('gl-on') };
});
// Frame rate over `ms`. With `scrollPx`, the page also scrolls that far each frame (touch-like).
const fps = (page, ms = 2000, scrollPx = 0) => page.evaluate(([ms, scrollPx]) => new Promise((res) => {
  let n = 0; const t0 = performance.now(); let worst = 0; let last = t0;
  const f = (t) => { n++; worst = Math.max(worst, t - last); last = t; if (scrollPx) scrollBy(0, scrollPx); if (t - t0 < ms) requestAnimationFrame(f); else res({ fps: Math.round((n * 1000) / (t - t0)), worstFrameMs: Math.round(worst) }); };
  requestAnimationFrame(f);
}), [ms, scrollPx]);

// axe-core, WCAG 2.1 A/AA. Contrast failures carry the measured colors and ratio;
// "needsReview" counts text axe could not judge (usually text over images or canvas).
async function a11y(page, axeSource) {
  if (!axeSource) return { skipped: 'axe-core not found: run npm i -D axe-core in the project' };
  await page.evaluate(axeSource);
  return page.evaluate(async () => {
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, resultTypes: ['violations', 'incomplete'] });
    const violations = r.violations.map((v) => ({
      id: v.id, impact: v.impact, help: v.help, count: v.nodes.length,
      nodes: v.nodes.slice(0, 4).map((n) => {
        const d = n.any.find((c) => c.data && c.data.contrastRatio)?.data;
        return d ? `${n.target.join(' ')} (${d.fgColor} on ${d.bgColor}, ${d.contrastRatio}:1, needs ${d.expectedContrastRatio})` : n.target.join(' ');
      }),
    }));
    const needsReview = r.incomplete.find((v) => v.id === 'color-contrast')?.nodes.length || 0;
    return { violations, serious: violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').length, contrastNeedsReview: needsReview };
  });
}

// Tab through the page like a keyboard user. Flags focus stops with no visible change in style
// (heuristic: compares the element, its pseudo-elements and first children focused vs blurred)
// and focus landing on elements that are invisible or off screen.
async function keyboard(page, shot) {
  const stops = [];
  const noVisibleFocus = [];
  const invisibleFocus = [];
  let repeats = 0;
  for (let i = 1; i <= tabs; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(250);
    const stop = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const style = (e, pseudo) => { const cs = getComputedStyle(e, pseudo); return [cs.outlineStyle, cs.outlineWidth, cs.outlineColor, cs.boxShadow, cs.backgroundColor, cs.color, cs.textDecorationLine, cs.borderColor, cs.opacity, cs.transform, cs.content].join('|'); };
      window.__snap = () => [style(el), style(el, '::before'), style(el, '::after'), ...[...el.children].slice(0, 3).map((c) => style(c))].join('#');
      window.__focused = el;
      let alpha = 1;
      for (let n = el; n; n = n.parentElement) alpha *= parseFloat(getComputedStyle(n).opacity);
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        label: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('href') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 40),
        href: el.getAttribute('href'),
        visible: alpha > 0.1 && r.width > 1 && r.height > 1 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth,
        focused: window.__snap(),
      };
    });
    if (!stop) { stops.push('(body: focus left the page)'); break; }
    if (i <= 4) await shot(page, `k-${String(i).padStart(2, '0')}-focus`);
    const blurred = await page.evaluate(async () => { window.__focused.blur(); await new Promise((r) => setTimeout(r, 300)); const s = window.__snap(); window.__focused.focus({ preventScroll: true }); return s; });
    const name = `${stop.tag} "${stop.label}"`;
    if (stops.length && stops[stops.length - 1] === name) repeats++;
    stops.push(name);
    if (!stop.visible) invisibleFocus.push(name);
    else if (blurred === stop.focused) noVisibleFocus.push(name);
    if (repeats >= 2) break;
  }
  const first = stops[0] || '';
  return {
    stops,
    skipLinkFirst: /skip|#main|#content/i.test(first),
    noVisibleFocus,
    invisibleFocus,
    stuck: repeats >= 2,
  };
}

// Point at things like a mouse user. Picks varied targets (engine-marked ones first, then
// buttons, then links in content, nav and footer, one per class signature) and moves the pointer
// onto each, off-center (magnetic pull is zero at the exact center), after checking that the
// target is really what sits under the pointer. A target reacts if its computed style changes
// (element, pseudo-elements, descendants, cursor follower) or the pixels around it change by more
// than the page's own idle motion. Both are needed: a finished letter roll looks identical to
// rest but its transforms changed, while a shader hover changes pixels but not the target's style.
// The changed properties tell a color swap from movement: a primary target (a link or button
// that is not legal, cookie, social or small footer text) whose hover only changes color lands
// in `colorOnly`, a list to review by eye (a full fill or inversion is a real treatment, a
// text-color swap is not). When the area already moves at rest (a live shader) and no style
// changed, pixels can't tell a hover apart: the target is `masked`, judged from its pair. Each
// target is saved as a clipped pair, h-NN-rest.png and h-NN-hover.png, at the same coordinates.
// Also records whether anything moves while the pointer is still, at the top and further down.
const COLOR_PROPS = new Set(['color', 'backgroundColor', 'borderColor', 'textDecorationLine', 'textDecorationColor']);
async function hover(page, save) {
  const scratch = await page.context().newPage();
  const diff = (a, b, r) => pxDiff(scratch, a, b, r);

  // Idle: pointer parked mid-left edge (the corners hold UI), cursor follower masked, after
  // intros and the follower have settled. Sampled at the top, then lower down if nothing moved.
  const mask = [page.locator('#cursor')];
  const still = async () => {
    await page.mouse.move(2, 450);
    await page.waitForTimeout(1500);
    const a = await snap(page, { mask });
    await page.waitForTimeout(1500);
    return (await diff(a, await snap(page, { mask }))) > 0.0005;
  };
  let idleAt = null;
  let idleFailed = null; // the idle check broke: idleMotion is then null, not false
  try {
    idleAt = (await still()) ? 'top' : null;
    if (!idleAt) {
      const room = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      for (const f of room > 200 ? [0.35, 0.7] : []) {
        await wheelTo(page, Math.round(room * f));
        if (await still()) { idleAt = `${Math.round(f * 100)}%`; break; }
      }
      if (room > 200) await wheelTo(page, 0);
    }
  } catch (e) { idleFailed = e.message.split('\n')[0]; }

  const targets = await page.evaluate((max) => {
    const sel = 'a[href], button, [role="button"], [data-magnetic], [data-cursor], [data-gl]';
    const rank = (e) => (e.matches('[data-cursor], [data-magnetic], [data-gl]') ? 0 : e.matches('button, [role="button"]') ? 1 : e.closest('main') ? 2 : 3);
    // Utility links may answer with color alone: legal, cookie, social, small footer text.
    const utility = (e) => {
      const href = e.getAttribute('href') || '';
      if (/privacy|legal|cookie|terms|imprint|impressum|colophon/i.test(href)) return true;
      if (/\/\/(www\.)?(instagram|twitter|x|linkedin|github|dribbble|behance|vimeo|youtube|tiktok|threads|bsky|mastodon|facebook|read)\.(com|net|app|social|cv)\b/i.test(href)) return true;
      return !!e.closest('footer') && rank(e) > 0 && parseFloat(getComputedStyle(e).fontSize) < 16;
    };
    const control = 'a[href], button, [role="button"]';
    // Visible text with spaces between nodes (innerText needs layout; clones have none).
    const text = (e) => {
      const parts = [];
      const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!n.parentElement.closest('[aria-hidden="true"]')) parts.push(n.textContent);
      return parts.join(' ').replace(/\s+/g, ' ').replace(/ ([,.;:!?])/g, '$1').trim();
    };
    const media = (e) => e.querySelector('img[alt]')?.getAttribute('alt') || e.querySelector('[role="img"][aria-label]')?.getAttribute('aria-label') || '';
    const seen = new Set();
    const picked = [];
    const all = [...document.querySelectorAll(sel)].filter((e) => {
      if (e.closest('[aria-hidden="true"], [hidden], #cursor, #curtain, #loader')) return false;
      // An image or cursor zone inside a link is tested through that link.
      if (!e.matches(control) && e.parentElement?.closest(control)) return false;
      const r = e.getBoundingClientRect();
      return r.width > 4 && r.height > 4 && getComputedStyle(e).visibility !== 'hidden';
    });
    all.sort((a, b) => rank(a) - rank(b));
    for (const e of all) {
      const sig = `${e.tagName}.${[...e.classList].sort().join('.')}|${e.closest('header, nav, footer, main')?.tagName || ''}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      e.setAttribute('data-qa-hover', picked.length);
      const interactive = e.matches(control);
      picked.push({
        i: picked.length,
        interactive,
        primary: interactive && !utility(e),
        label: `${e.tagName.toLowerCase()} "${(text(e) || e.getAttribute('aria-label') || media(e) || e.getAttribute('href') || e.tagName).trim().replace(/\s+/g, ' ').slice(0, 40)}"`,
      });
      if (picked.length >= max) break;
    }
    const props = ['color', 'backgroundColor', 'borderColor', 'textDecorationLine', 'textDecorationColor', 'backgroundSize', 'backgroundPosition', 'opacity', 'transform', 'translate', 'scale', 'rotate', 'clipPath', 'filter', 'letterSpacing', 'boxShadow', 'fontVariationSettings'];
    window.__hoverSnap = (e) => {
      const snap = {};
      const add = (key, el, pseudo) => { const cs = getComputedStyle(el, pseudo); for (const p of props) snap[`${key}:${p}`] = cs[p]; };
      add('self', e);
      add('before', e, '::before');
      add('after', e, '::after');
      [...e.querySelectorAll('*')].slice(0, 24).forEach((c, i) => add(`child${i}`, c));
      const cursor = document.getElementById('cursor');
      if (cursor) snap['cursor:follower'] = cursor.className;
      return snap;
    };
    return picked;
  }, hovers);

  const results = [];
  const covered = [];
  const skipped = []; // targets that timed out or threw: skipped, the pass goes on
  const T = { timeout: 5000 };
  for (const t of targets) {
    try {
      const loc = page.locator(`[data-qa-hover="${t.i}"]`);
      await loc.evaluate((e) => e.scrollIntoView({ block: 'center' }), undefined, T);
      await page.waitForTimeout(900);
      const box = await loc.boundingBox(T);
      if (!box || box.y + box.height < 0 || box.y > 900) continue;
      const at = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.4 };
      const hit = await loc.evaluate((e, { x, y }) => { const h = document.elementFromPoint(x, y); return !!h && (h === e || e.contains(h)); }, at, T);
      if (!hit) { covered.push(t.label); continue; }
      const away = box.x > 720 ? { x: 2, y: 450 } : { x: 1438, y: 450 };
      await page.mouse.move(away.x, away.y);
      await page.waitForTimeout(600);
      const x = Math.max(0, box.x - 24);
      const y = Math.max(0, box.y - 24);
      const clip = { x, y, width: Math.min(box.x + box.width + 24, 1440) - x, height: Math.min(box.y + box.height + 24, 900) - y };
      const restStyle = await loc.evaluate((e) => window.__hoverSnap(e), undefined, T);
      const rest1 = await snap(page, { clip });
      await page.waitForTimeout(700);
      const rest2 = await snap(page, { clip });
      await page.mouse.move(at.x, at.y, { steps: 8 });
      await page.waitForTimeout(700);
      const hoverStyle = await loc.evaluate((e) => window.__hoverSnap(e), undefined, T);
      const hovered = await snap(page, { clip });
      // Pixels are judged inside the target's own box: the saved pairs keep a margin for context,
      // but a moving neighbour in that margin must not hide a dead link.
      const ox = Math.max(0, Math.round(box.x - x));
      const oy = Math.max(0, Math.round(box.y - y));
      const own = {
        x: ox, y: oy,
        width: Math.max(1, Math.floor(Math.min(box.x + box.width, x + clip.width) - x) - ox),
        height: Math.max(1, Math.floor(Math.min(box.y + box.height, y + clip.height) - y) - oy),
      };
      const noise = await diff(rest1, rest2, own);
      const pixels = await diff(rest2, hovered, own) > Math.max(0.01, noise * 2);
      const changed = [...new Set(Object.keys(restStyle).filter((k) => restStyle[k] !== hoverStyle[k]).map((k) => k.split(':')[1]))];
      const react = changed.length ? (changed.every((p) => COLOR_PROPS.has(p)) ? 'color' : 'moves')
        : pixels ? 'pixels' : noise > 0.05 ? 'masked' : 'none';
      const n = `h-${String(results.length + 1).padStart(2, '0')}`;
      save(`${n}-rest`, rest2);
      save(`${n}-hover`, hovered);
      results.push({ shot: n, label: t.label, interactive: t.interactive, primary: t.primary, react, changed });
    } catch (e) { skipped.push(`${t.label}: ${e.message.split('\n')[0]}`); }
  }
  await scratch.close();
  const cursorFollower = await page.evaluate(() => !!document.querySelector('#cursor.is-ready')).catch(() => null);
  return {
    targets: results,
    noHoverChange: results.filter((r) => r.interactive && r.react === 'none').map((r) => `${r.shot} ${r.label}`),
    colorOnly: results.filter((r) => r.primary && r.react === 'color').map((r) => `${r.shot} ${r.label}`),
    covered,
    skipped,
    cursorFollower,
    idleMotion: idleFailed ? null : !!idleAt,
    idleAt,
    ...(idleFailed && { idleFailed }),
  };
}

// A browser that died mid-run (a GPU crash) is relaunched once on whatever renderer starts, and the passes
// and pages after it use that one; a second death fails them as before.
let relaunched = false;
async function revive(report) {
  if (browser.isConnected()) return;
  if (relaunched) throw new Error('the browser closed again after a relaunch');
  relaunched = true;
  const was = report.gpu;
  browser = await launch({ software: true });
  report.gpu = browser.gpu?.renderer ?? null;
  report.softwareGpu = browser.gpu?.software ?? null;
  report.notes.push(`the browser closed during the run and was relaunched on ${report.gpu || 'a software renderer'}: passes before this point ran on ${was || 'an unknown GPU'}`);
}

async function shootPage(axeSource, url, out) {
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(out)) if (f.endsWith('.png')) fs.rmSync(path.join(out, f));
  const report = { url, gpu: browser.gpu?.renderer ?? null, softwareGpu: browser.gpu?.software ?? null, errors: [], failed: [], desktop: {}, mobile: {}, files: [], notes: [] };
  shots.fallbacks = 0;
  // no frame: the keyboard and hover passes only click it away
  // returns {label, gone} or null; strict: a click that left the overlay up is not recorded as dismissed
  const gate = async (page, tag, frame, patience = 0, strict = false) => { const r = await dismiss(page, patience, frame && (() => shot(page, frame))); if (r && (r.gone || !strict)) (report.dismissed ||= {})[tag] = r.label; return r; };
  const shot = async (page, name) => {
    const file = path.join(out, `${name}.png`);
    await snap(page, { path: file });
    report.files.push(file);
  };
  const save = (name, buf) => {
    const file = path.join(out, `${name}.png`);
    fs.writeFileSync(file, buf);
    report.files.push(file);
  };
  // Shooting a missing URL on purpose (to review the 404 page) is not an error.
  const expect404 = /404|not-?found|nothing|missing/i.test(new URL(url).pathname);
  const watch = (page, tag) => {
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (expect404 && /status of 404/.test(m.text())) return;
      report.errors.push(`[${tag}] ${m.text()}`);
    });
    page.on('pageerror', (e) => report.errors.push(`[${tag}] pageerror: ${e.message}`));
    page.on('requestfailed', (r) => report.failed.push(`[${tag}] ${r.url()} ${r.failure()?.errorText}`));
    page.on('response', (r) => {
      if (r.status() < 400) return;
      if (expect404 && r.status() === 404 && r.request().resourceType() === 'document') return;
      report.failed.push(`[${tag}] ${r.status()} ${r.url()}`);
    });
  };

  // One pass failing (a call that times out) must not cost the page what the other passes shot and
  // measured: the first line of the error goes to report.passFailed[pass] and the next pass runs.
  // With `ctxOpts` the pass gets its own browser context, closed afterwards, and a time limit: a call into a
  // page whose main thread is stuck (evaluate, wheel, a context close) has no timeout of its own and would wait
  // forever. At the limit the context is closed, which fails whatever the pass was waiting on, and the next pass runs.
  const limit = { mobile: 420, hover: 180 + hovers * 30 }; // seconds; the rest 240 (a healthy hover pass on a heavy page took 290 s)
  const pass = async (name, ctxOpts, fn) => {
    let ctx, timer;
    try {
      if (ctxOpts) { await revive(report); ctx = await browser.newContext(ctxOpts); }
      const run = fn(ctx);
      run.catch(() => {});
      const secs = limit[name] ?? 240;
      await (ctxOpts ? Promise.race([run, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`pass timed out after ${secs} s and was closed`)), secs * 1000); })]) : run);
    } catch (e) { (report.passFailed ||= {})[name] = e.message.split('\n')[0]; } finally {
      clearTimeout(timer);
      // a context that will not close means a wedged browser: end it, and the next pass relaunches it
      let wait;
      const closed = await Promise.race([ctx?.close().then(() => true, () => true), new Promise((ok) => { wait = setTimeout(ok, 10000, false); })]);
      clearTimeout(wait);
      if (closed === false) await browser.close().catch(() => {});
    }
  };

  // Desktop
  let introMs = 0; // from the page being ready (loaded, loader gone) to the hero frame
  let desktopCover = null; // the full-screen box the desktop hero frame still sat behind, if any
  await pass('desktop', { viewport: { width: 1440, height: 900 } }, async (ctx) => {
    await ctx.addInitScript(vitalsInit);
    const page = await ctx.newPage();
    watch(page, 'desktop');
    const t0 = Date.now();
    report.desktop.loadMs = await open(page, url, t0);
    const loader = await hadLoader(page);
    await page.waitForTimeout(400);
    await shot(page, 'd-00-firstpaint');
    await page.waitForFunction(loaderGone, null, { timeout: 8000 }).catch(() => report.errors.push('[desktop] loader still present after 8s'));
    const ready = Date.now();
    report.desktop.loaderMs = loader ? ready - t0 : null;
    let settled = await settle(page, t0, 1600, 8000);
    introMs = Date.now() - ready;
    if (await gate(page, 'desktop', 'd-00-gate')) settled = await settle(page, t0, 1000, 8000); // a gate shows once the intro is done: settle again behind it
    report.desktop.settledMs = settled.settledMs;
    await shot(page, 'd-01-hero');
    desktopCover = await covered(page).catch(() => null);
    report.desktop.vitals = await vitals(page);
    await page.mouse.move(720, 450);
    const m = await metrics(page);
    report.desktop = { ...report.desktop, ...m };
    const max = m.height - 900;
    for (let i = 1; i <= steps; i++) {
      await wheelTo(page, Math.round((max * i) / steps));
      await shot(page, `d-${String(i + 1).padStart(2, '0')}-scroll`);
    }
    // FPS while scrolling back up through the page
    const fpsP = fps(page, 2500);
    for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -500); await page.waitForTimeout(120); }
    report.desktop.scrollFps = await fpsP;
    if (nav) await pass('nav', null, async () => {
      await wheelTo(page, 0);
      // Up to four links to other pages on this site, relative or absolute. Some can't be
      // clicked (inside a carousel, an off-canvas menu), so each gets a short try.
      const links = await page.evaluate(() => {
        const out = [];
        for (const a of document.querySelectorAll('a[href]')) {
          const u = new URL(a.href, location.href);
          if (u.origin !== location.origin || u.pathname === location.pathname || a.target === '_blank' || a.hasAttribute('download')) continue;
          if (/\.(?!html?$)[a-z0-9]{2,5}$/i.test(u.pathname) || out.some((l) => l.path === u.pathname)) continue;
          a.setAttribute('data-qa-nav', out.length);
          out.push({ i: out.length, path: u.pathname });
          if (out.length >= 4) break;
        }
        return out;
      });
      let href = null;
      for (const l of links) {
        const link = page.locator(`[data-qa-nav="${l.i}"]`);
        try {
          await link.scrollIntoViewIfNeeded({ timeout: 3000 });
          await page.waitForTimeout(800);
          await link.click({ timeout: 3000 });
          href = l.path;
          break;
        } catch {}
      }
      if (!href) report.notes.push(`--nav: no link to another page could be clicked (tried ${links.map((l) => l.path).join(', ') || 'none found'})`);
      if (href) {
        await page.waitForTimeout(300);
        await shot(page, 'd-90-transition-a');
        await page.waitForTimeout(400);
        await shot(page, 'd-90-transition-b');
        await page.waitForTimeout(500);
        await shot(page, 'd-90-transition-c');
        await page.waitForURL((u) => u.pathname.startsWith(href.replace(/\/$/, '')), { timeout: 8000 }).catch(() => report.errors.push(`[nav] did not reach ${href}`));
        await page.waitForTimeout(2200);
        await shot(page, 'd-91-after-nav');
        report.desktop.nav = { href, scrollYAfter: await page.evaluate(() => scrollY), title: await page.title() };
        await page.goBack({ timeout: 10000 }).catch(() => report.notes.push('--nav: going back did not finish loading within 10 s'));
        await page.waitForTimeout(2500);
        await shot(page, 'd-92-back');
      }
    });
  });
  // A first load that fails leaves nothing to report: that stays a failed page.
  if (!report.files.length) throw new Error(report.passFailed?.desktop || 'nothing could be shot');

  // Fresh desktop loads below wait as long as the desktop pass did between the page being ready
  // and the hero frame, so their frames don't land mid-intro either. With a #loader, its end
  // already marks the intro's end, and the fixed wait covers the hero's entrance.
  const introWait = (fixed) => (report.desktop.loaderMs != null ? fixed : Math.max(fixed, introMs));

  // Keyboard: a fresh load, then Tab from the top of the page.
  await pass('keyboard', { viewport: { width: 1440, height: 900 } }, async (ctx) => {
    const page = await ctx.newPage();
    watch(page, 'keyboard');
    await open(page, url, Date.now());
    await page.waitForFunction(loaderGone, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(introWait(1600));
    await gate(page, 'keyboard', null); // the tab order is the page's, not the banner's
    report.keyboard =await keyboard(page, shot);
  });

  // Hover: a fresh load, the pointer still for a moment, then onto each target.
  await pass('hover', { viewport: { width: 1440, height: 900 } }, async (ctx) => {
    const page = await ctx.newPage();
    watch(page, 'hover');
    await open(page, url, Date.now());
    await page.waitForFunction(loaderGone, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(introWait(2200));
    await gate(page, 'hover', null); // hover targets are the page's, not the banner's
    const { idleMotion, idleAt, ...h } = await hover(page, save);
    report.desktop.idleMotion = idleMotion;
    report.desktop.idleAt = idleAt;
    report.hover = h;
  });

  // Mobile, on a mid-range phone: 4x CPU slowdown and slow 4G, like Lighthouse's mobile run.
  await pass('mobile', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, async (ctx) => {
    await ctx.addInitScript(vitalsInit);
    const page = await ctx.newPage();
    watch(page, 'mobile');
    if (throttle) {
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await cdp.send('Network.enable');
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
    }
    const t0 = Date.now();
    const loadMs = await open(page, url, t0, 60000);
    const loader = await hadLoader(page);
    await page.waitForFunction(loaderGone, null, { timeout: 20000 }).catch(() => report.errors.push('[mobile] loader still present after 20s'));
    const loaderMs = loader ? Date.now() - t0 : null;
    let { settledMs } = await settle(page, t0, 1800, 8000);
    // on the slow phone an intro still running at the cap may not have shown its gate yet: wait up to 6 s for it
    const first = await gate(page, 'mobile', 'm-00-gate', settledMs == null ? 6000 : 0, true);
    if (first?.gone) ({ settledMs } = await settle(page, t0, 1000, 8000));
    // a splash or loader can outlast that on the throttled phone (its button shows ~20 s in) while a real phone is past it:
    // keep clicking and looking for up to 20 s more, and record the wait; a cover the desktop ended on too is the site's own screen.
    // A click counts only once the overlay went (a button still fading in takes it and does nothing): `missed` counts the others, at most 5
    const cover = await covered(page).catch(() => null);
    if (cover && cover !== desktopCover) {
      const from = Date.now();
      let outcome = 'timeout', missed = first && !first.gone ? 1 : 0, framed = !!first; // the m-00-gate frame is taken at the first click
      while (Date.now() - from < 20000) {
        const r = missed < 5 && await gate(page, 'mobile', framed ? null : 'm-00-gate', 0, true);
        if (r) framed = true;
        if (r?.gone) { outcome = 'dismissed'; break; }
        if (r) missed++;
        const now = await covered(page).catch(() => cover);
        if (!now || now === desktopCover) { outcome = 'cleared'; break; }
        await page.waitForTimeout(500);
      }
      report.phoneCoverWait = { seconds: +((Date.now() - from) / 1000).toFixed(1), outcome, missed };
      if (outcome !== 'timeout') ({ settledMs } = await settle(page, t0, 1000, 8000));
    }
    await shot(page, 'm-01-hero');
    const v = await vitals(page);
    report.mobile = { throttled: throttle, loadMs, loaderMs, settledMs, vitals: v, ...(await metrics(page)) };
    report.mobile.scrollFps = await fps(page, 2500, 6);
    await page.evaluate(() => scrollTo(0, 0));
    const max = report.mobile.height - 844;
    for (let i = 1; i <= Math.min(steps, 5); i++) {
      await page.evaluate((y) => scrollTo(0, y), Math.round((max * i) / Math.min(steps, 5)));
      await page.waitForTimeout(1500);
      await shot(page, `m-${String(i + 1).padStart(2, '0')}-scroll`);
    }
  });

  // Reduced motion: content must be fully visible with no animation. Also the axe pass, since
  // every text is in its final state here.
  await pass('reduced', { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }, async (ctx) => {
    const page = await ctx.newPage();
    watch(page, 'reduced');
    const t0 = Date.now();
    await open(page, url, Date.now());
    // `moving`: the screen was still changing 1.5 s after load, with reduced motion requested.
    let { changing: moving } = await settle(page, t0, 1500, 4000);
    if (await gate(page, 'reduced', 'r-00-gate')) ({ changing: moving } = await settle(page, t0, 1000, 4000));
    await shot(page, 'r-01-hero');
    report.reduced = await page.evaluate(() => ({
      hiddenText: [...document.querySelectorAll('h1,h2,h3,p,a')].filter((e) => {
        const cs = getComputedStyle(e);
        return e.getBoundingClientRect().height > 0 && (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05);
      }).length,
    }));
    report.reduced.moving = moving;
    await pass('axe', null, async () => { report.a11y = await a11y(page, axeSource); });
    report.a11y ??= { skipped: `axe failed: ${report.passFailed.axe}` };
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight / 2));
    await page.waitForTimeout(600);
    await shot(page, 'r-02-mid');
  });

  if (report.softwareGpu !== false) report.notes.push(`WebGL ran on a software GPU (${report.gpu || 'no renderer reported'}), so FPS and WebGL effects understate a real device: treat FPS as a floor`);
  if (report.dismissed) report.notes.push(`dismissed: an age gate or consent banner was accepted (${Object.entries(report.dismissed).map(([p, l]) => `${p}: "${l}"`).join(', ')}) after a frame of it (*-00-gate.png; none for keyboard and hover, which only click it away); the later frames show the site behind it`);
  if (report.phoneCoverWait) report.notes.push(`phoneCoverWait: a full-screen cover (splash, loader) was still up on the throttled phone after the first settle; waited ${report.phoneCoverWait.seconds} s more (${report.phoneCoverWait.outcome}: ${{ dismissed: 'its accept button was clicked and the cover went, after a m-00-gate frame', cleared: 'it went away by itself', timeout: 'it never went, so m-01-hero shows the cover' }[report.phoneCoverWait.outcome]}). A slow phone start the visitor would feel less on a real phone; weigh it as a slow start, not a broken page`);
  if (throttle) report.notes.push('mobile runs at 4x CPU slowdown on slow 4G: mobile.vitals and mobile.scrollFps are the numbers that count');
  report.notes.push('loadMs: ms from navigation to the load event, null if it had not fired after 30 s (desktop) or 60 s (phone); a heavy page takes long, while visitors see content at vitals.lcpMs. loaderMs: ms until the #loader ended, null when the page has none');
  report.notes.push('settledMs: ms from navigation by which the first screen stopped changing, never before the fixed wait. null: still changing at the cap, either a long intro or continuous motion (a live shader, video); d-01-hero / m-01-hero tell which. reduced.moving: the screen was still changing 1.5 s after load with reduced motion on');
  if (shots.fallbacks) {
    report.screenshotFallbacks = shots.fallbacks;
    report.notes.push(`screenshotFallbacks: ${shots.fallbacks} frame(s) came from a raw CDP capture because Playwright's screenshot timed out (fonts or a frame that never settled); there, a mask was not applied`);
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}

// The numbers to act on, one line per page.
const brief = (name, r) => ({
  page: name,
  url: r.url,
  gpu: r.gpu,
  softwareGpu: r.softwareGpu,
  dismissed: r.dismissed ?? null,
  phoneCoverWait: r.phoneCoverWait ?? null,
  errors: r.errors.length + r.failed.length,
  overflow: !!(r.desktop.overflowX || r.mobile.overflowX),
  smallTargets: r.mobile.smallTargets?.length || 0,
  hiddenTextReduced: r.reduced?.hiddenText ?? null,
  movingReduced: r.reduced?.moving ?? null,
  heroSettledMs: r.desktop.settledMs ?? null,
  mobileLcpMs: r.mobile.vitals?.lcpMs ?? null,
  mobileCls: r.mobile.vitals?.cls ?? null,
  desktopFps: r.desktop.scrollFps?.fps ?? null,
  mobileFps: r.mobile.scrollFps?.fps ?? null,
  axeSerious: r.a11y?.serious ?? null,
  axeViolations: r.a11y?.violations?.map((v) => `${v.id} x${v.count}`) ?? r.a11y?.skipped,
  skipLinkFirst: r.keyboard?.skipLinkFirst ?? null,
  noVisibleFocus: r.keyboard?.noVisibleFocus?.length ?? null,
  invisibleFocus: r.keyboard?.invisibleFocus?.length ?? null,
  noHoverChange: r.hover?.noHoverChange?.length ?? null,
  colorOnly: r.hover?.colorOnly?.length ?? null,
  idleMotion: r.desktop.idleMotion ?? null,
  screenshotFallbacks: r.screenshotFallbacks ?? 0,
  passFailed: r.passFailed ?? null,
});

let browser = await launch();
const axeSource = await loadAxe();
if (crawl) {
  const t0 = Date.now();
  const budgetMs = parseFloat(opt('budget', '600')) * 1000;
  const targets = await pickPages(url, parseInt(opt('max', '8'), 10), browser);
  const summary = [];
  const summaryFile = path.join(outRoot, 'summary.json');
  // after every page, so a cut-off run keeps what it finished; written whole and renamed, so a kill mid-write can't truncate it
  const writeSummary = () => { fs.writeFileSync(`${summaryFile}.tmp`, JSON.stringify(summary, null, 2)); fs.renameSync(`${summaryFile}.tmp`, summaryFile); };
  fs.mkdirSync(outRoot, { recursive: true });
  fs.rmSync(summaryFile, { force: true }); // a previous run's summary must not pass for this one
  for (const t of targets) {
    if (t.name !== 'home' && t.name !== '404' && Date.now() - t0 >= budgetMs) {
      console.error(`skipping ${t.name}: time budget spent`);
      summary.push({ page: t.name, url: t.url, skipped: 'time budget', ...(t.pickedBy && { pickedBy: t.pickedBy }) });
      writeSummary();
      continue;
    }
    console.error(`shooting ${t.name}: ${t.url}`);
    // One page the browser can't get through must not cost the rest of the crawl.
    try {
      summary.push({ ...brief(t.name, await shootPage(axeSource, t.url,path.join(outRoot, t.name))), ...(t.pickedBy && { pickedBy: t.pickedBy }) });
    } catch (e) {
      const why = e.message.split('\n')[0];
      console.error(`  failed: ${why}`);
      summary.push({ page: t.name, url: t.url, shootFailed: why, ...(t.pickedBy && { pickedBy: t.pickedBy }) });
      for (const c of browser.contexts()) await c.close().catch(() => {});
    }
    writeSummary();
  }
  const skipped = summary.filter((s) => s.skipped).length;
  console.log(JSON.stringify(summary, null, 2));
  console.log(`\n${targets.length - skipped} pages shot into ${outRoot}/<page>/ (report.json in each)${skipped ? `, ${skipped} skipped for the time budget` : ''}. Read every PNG.`);
} else {
  const report = await shootPage(axeSource, url, outRoot);
  console.log(JSON.stringify({ ...report, files: `${report.files.length} screenshots in ${outRoot}` }, null, 2));
}
await browser.close();
