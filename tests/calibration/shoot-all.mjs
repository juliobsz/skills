#!/usr/bin/env node
// Resumable calibration captures. Use --jobs 1 for meaningful phone/FPS timings.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { swapFailed, takeLock } from './sample.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i > -1 ? args[i + 1] : d; };
const here = path.dirname(fileURLToPath(import.meta.url));
const data = path.resolve(opt('data', path.join(here, 'data')));
const repo = path.resolve(here, '../..');
const cwd = path.join(os.homedir(), '.cache', 'jury');
const jobs = +opt('jobs', 1), timeout = +opt('timeout', 1500), budget = +opt('budget', 600);
const limit = +opt('limit', Infinity), swapRounds = +opt('swap-rounds', 2);
if (!Number.isInteger(jobs) || jobs < 1 || !Number.isFinite(timeout) || timeout <= 0 || !Number.isFinite(budget) || budget <= 0 || !Number.isInteger(swapRounds) || swapRounds < 0 || !(limit === Infinity || Number.isInteger(limit) && limit >= 0)) throw new Error('Invalid jobs, timeout, budget, swap-rounds or limit');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => { fs.writeFileSync(file + '.tmp', JSON.stringify(value, null, 2) + '\n'); fs.renameSync(file + '.tmp', file); };
const sampleFile = path.join(data, 'sample.json'), progressFile = path.join(data, 'progress.json');
let sample = read(sampleFile);
const fresh = args.includes('--fresh'), refresh = args.includes('--refresh');
let previous = !fresh && fs.existsSync(progressFile) ? read(progressFile) : null;
// Replay a saved swap transaction if interrupted between the two file writes.
if (previous?.pendingSwap) sample = previous.pendingSwap;
const only = opt('only', '').split(',').filter(Boolean);
const selected = new Set(only);
for (const swap of sample.swaps || []) if (selected.has(swap.from)) selected.add(swap.to);
const slots = sample.sites.map((s, i) => ({ s, i })).filter(({ s }) => !only.length || selected.has(s.slug)).slice(0, limit).map(({ i }) => i);
const sites = () => slots.map((i) => sample.sites[i]);
const childArgs = (site) => ({ audit: [site.url], shoot: [site.url, '--crawl', '--nav', '--out', path.join(data, 'evidence', site.slug, 'shots'), '--budget', String(budget)] });
function classify(status, summary) {
  if (!Array.isArray(summary)) throw new Error('Invalid shots/summary.json: expected array');
  const pageNames = { shot: [], skipped: [], failed: [] };
  for (const page of summary) pageNames[page.skipped ? 'skipped' : Object.hasOwn(page, 'shootFailed') ? 'failed' : 'shot'].push(page.page);
  const ok = pageNames.shot.includes('home');
  return { ok, partial: ok && (status.timedOut || status.shootExit !== 0 || pageNames.skipped.length > 0 || pageNames.failed.length > 0),
    pagesShot: pageNames.shot.length, pagesSkipped: pageNames.skipped.length, pagesFailed: pageNames.failed.length, pageNames };
}
const statusFor = (site) => {
  try {
    const dir = path.join(data, 'evidence', site.slug);
    const status = read(path.join(dir, 'status.json'));
    try { return { ...status, ...classify(status, read(path.join(dir, 'shots', 'summary.json'))) }; }
    catch { return { ...status, ok: false, partial: false }; }
  } catch { return null; }
};
function statistics(completed = new Set(), activeSites = new Map()) {
  const perTier = Object.fromEntries(['sotd', 'hm', 'nominee'].map((tier) => [tier, { ok: 0, partial: 0, failed: 0, pending: 0 }]));
  const durations = [];
  const selectedSlugs = new Set(sites().map((s) => s.slug));
  for (const site of sample.sites) {
    const status = statusFor(site);
    const pending = activeSites.has(site.slug) || (!status || (refresh && selectedSlugs.has(site.slug) && !completed.has(site.slug)));
    const counts = perTier[site.tier];
    counts[pending ? 'pending' : !status.ok ? 'failed' : 'ok']++;
    if (!pending && status.ok && status.partial) counts.partial++;
    if (!pending && Number.isFinite(status.ms)) durations.push(status.ms / 1000);
  }
  durations.sort((a, b) => a - b);
  const totals = Object.values(perTier).reduce((a, t) => { for (const k of Object.keys(t)) a[k] = (a[k] || 0) + t[k]; return a; }, {});
  return { perTier, durations, totals };
}
if (args.includes('--dry-run')) {
  console.log(`node=${process.execPath}\nscript=${fileURLToPath(import.meta.url)}\ndata=${data}\nsample=${sampleFile}\nevidence=${path.join(data, 'evidence')}\ncwd=${cwd}`);
  console.log(`jobs=${jobs} timeout=${timeout}s budget=${budget}s swap-rounds=${swapRounds} round=${previous?.round || 0} fresh=${fresh} refresh=${refresh}`);
  if (fresh) console.log('Would archive evidence and reset progress; sample order is preserved.');
  for (const site of sites()) {
    console.log(`${!fresh && !refresh && statusFor(site)?.ok ? 'skip' : 'shoot'} ${site.slug} tier=${site.tier} split=${site.split}`);
    for (const [name, flags] of Object.entries(childArgs(site))) console.log(`  ${JSON.stringify([process.execPath, path.join(repo, 'jury', 'scripts', `${name}.mjs`), ...flags])}`);
  }
  const { totals } = statistics(new Set(previous?.finished ? [] : previous?.completed || []));
  console.log(`Progress: total=${sample.sites.length} done=${sample.sites.length - totals.pending} ok=${totals.ok} partial=${totals.partial} failed=${totals.failed} pending=${totals.pending}`);
  console.log('Replacement rounds use ordered reserves for failed selected sites; their identities depend on capture results.');
  process.exit(0);
}
process.on('exit', takeLock(path.join(data, 'shoot.lock')));
if (fresh) {
  const evidence = path.join(data, 'evidence');
  if (fs.existsSync(evidence)) fs.renameSync(evidence, path.join(data, `evidence-old-${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}`));
  if (fs.existsSync(progressFile)) fs.unlinkSync(progressFile);
}
if (previous?.pendingSwap) { write(sampleFile, sample); delete previous.pendingSwap; }
const log = (line) => { console.log(line); fs.appendFileSync(path.join(data, 'shoot.log'), line + '\n'); };
const active = new Set(), activeSites = new Map();
const started = Date.now();
let round = previous?.finished ? 0 : previous?.round || 0; // a finished run's rounds don't use up the next run's
let phase = previous?.finished ? 'capturing' : previous?.phase || 'capturing';
let roundSlugs = !previous?.finished && previous?.roundSlugs || sites().map((s) => s.slug);
let completed = new Set(previous?.finished ? [] : previous?.completed || []);
let lastErrors = previous?.lastErrors || [];
const startedAt = previous?.startedAt || new Date(started).toISOString();
function progress(finished = false, pendingSwap) {
  const { perTier, durations, totals } = statistics(completed, activeSites);
  const n = durations.length;
  write(progressFile, { pid: process.pid, startedAt, updatedAt: new Date().toISOString(), finished, finishedAt: finished ? new Date().toISOString() : null,
    round, swapRounds: round, phase, roundSlugs, completed: [...completed], total: sample.sites.length, done: sample.sites.length - totals.pending,
    ok: totals.ok, partial: totals.partial, failed: totals.failed,
    active: activeSites.size ? activeSites.values().next().value : null, activeSites: [...activeSites.values()],
    medianSeconds: n ? (durations[Math.floor((n - 1) / 2)] + durations[Math.floor(n / 2)]) / 2 : null, perTier, lastErrors, ...(pendingSwap ? { pendingSwap } : {}) });
}
// Every process under `pid` (POSIX). Playwright starts Chromium in a process group of its own, so the child's group
// alone misses the browser.
function descendants(pid) {
  let rows;
  try { rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((l) => l.trim().split(/\s+/).map(Number)); } catch { return []; }
  const out = [];
  for (let i = 0, ids = [pid]; i < ids.length; i++) for (const [p, pp] of rows) if (pp === ids[i]) { ids.push(p); out.push(p); }
  return out;
}
async function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') return new Promise((resolve) => {
    const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', resolve); killer.on('close', resolve);
  });
  // SIGTERM first, so Playwright closes its browsers and temp profiles; then SIGKILL whatever is left, Chromium included
  const tree = descendants(child.pid);
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  if (child.exitCode === null && child.signalCode === null) await new Promise((resolve) => { const t = setTimeout(resolve, 5000); child.once('close', () => { clearTimeout(t); resolve(); }); });
  for (const p of [-child.pid, ...tree, ...tree.map((p) => -p)]) try { process.kill(p, 'SIGKILL'); } catch {}
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => { await Promise.all([...active].map(killTree)); process.exit(130); });

async function capture(site) {
  const dir = path.join(data, 'evidence', site.slug), statusFile = path.join(dir, 'status.json');
  if ((!refresh || completed.has(site.slug)) && statusFor(site)?.ok === true) {
    console.log(`skip ${site.slug}`); write(statusFile, statusFor(site)); completed.add(site.slug); progress(); return;
  }
  fs.mkdirSync(dir, { recursive: true });
  const start = Date.now();
  const status = { slug: site.slug, url: site.url, ok: false, partial: false, startedAt: new Date(start).toISOString(), ms: 0, shootExit: null, auditExit: null, timedOut: false, error: null, stderrTail: '', pagesShot: 0, pagesSkipped: 0, pagesFailed: 0, pageNames: { shot: [], skipped: [], failed: [] } };
  activeSites.set(site.slug, { slug: site.slug, startedAt: status.startedAt }); progress();
  const errors = [];
  const shots = path.join(dir, 'shots');
  if (fs.existsSync(path.join(shots, 'summary.json'))) fs.unlinkSync(path.join(shots, 'summary.json'));
  async function run(script, scriptArgs, output) {
    const remaining = timeout * 1000 - (Date.now() - start);
    const fd = fs.openSync(path.join(dir, output), 'w');
    if (remaining <= 0) { fs.closeSync(fd); status.timedOut = true; return null; }
    return new Promise((resolve) => {
      let child;
      try { child = spawn(process.execPath, [path.join(repo, 'jury', 'scripts', script), ...scriptArgs], { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', fd, 'pipe'] }); }
      finally { fs.closeSync(fd); }
      active.add(child);
      const timer = setTimeout(() => { status.timedOut = true; void killTree(child); }, remaining);
      child.stderr?.on('data', (chunk) => { status.stderrTail = (status.stderrTail + chunk.toString()).slice(-16000); });
      child.on('error', (e) => errors.push(`${script}: ${e.message}`));
      child.on('close', (code) => { clearTimeout(timer); active.delete(child); resolve(code); });
    });
  }
  console.log(`start ${site.slug} (${site.tier})`);
  try {
    const flags = childArgs(site);
    status.auditExit = await run('audit.mjs', flags.audit, 'audit.txt');
    status.shootExit = await run('shoot.mjs', flags.shoot, 'shoot.txt');
    if (status.timedOut) errors.push(`Site timeout after ${timeout}s`);
    if (status.shootExit !== 0) errors.push(`shoot exited ${status.shootExit}`);
    if (status.auditExit !== null && ![0, 1].includes(status.auditExit)) errors.push(`audit exited ${status.auditExit}`);
    const summary = read(path.join(shots, 'summary.json'));
    Object.assign(status, classify(status, summary));
    if (!status.ok) errors.push('Home was not shot');
  } catch (e) { errors.push(e.message); }
  status.ms = Date.now() - start;
  status.error = errors.join('; ') || null;
  write(statusFile, status);
  if (status.error) lastErrors = [...lastErrors, { slug: site.slug, error: status.error }].slice(-5);
  activeSites.delete(site.slug); completed.add(site.slug); progress();
  log(`${new Date().toISOString()} ${site.slug} ok=${status.ok} partial=${status.partial} seconds=${(status.ms / 1000).toFixed(1)} error=${status.error || '-'}${!status.ok && status.stderrTail ? ` stderr=${JSON.stringify(status.stderrTail.slice(-2000))}` : ''}`);
}

progress();
while (true) {
  if (phase === 'capturing') {
    // also any selected site never attempted: a resume with a wider --only/--limit, or a slot sample.mjs --replace refilled
    const queue = sites().filter((s) => roundSlugs.includes(s.slug) || !statusFor(s));
    log(`Capture round ${round}/${swapRounds}: ${queue.length} selected sites`);
    let index = 0;
    await Promise.all(Array.from({ length: jobs }, async () => { while (index < queue.length) await capture(queue[index++]); }));
    phase = 'complete'; progress();
  }
  if (!sites().some((s) => statusFor(s)?.ok === false) || round >= swapRounds) break;
  const next = structuredClone(sample);
  const messages = [];
  const swaps = swapFailed(next, { data, only: new Set(sites().map((s) => s.slug)), log: (line) => messages.push(line) });
  if (!swaps.length) { log(`Swap round ${round + 1}: no eligible reserves; ${messages.join('; ')}`); break; }
  round++; phase = 'capturing'; roundSlugs = swaps.map((s) => s.to); completed = new Set();
  // Save the new sample in progress first so a crash cannot consume a round twice.
  progress(false, next);
  write(sampleFile, next); sample = next; progress();
  log(`Swap round ${round}/${swapRounds}: ${swaps.length} replacements`);
  for (const line of messages) log(line);
}
for (const tier of ['sotd', 'hm', 'nominee']) {
  const results = sites().filter((s) => s.tier === tier).map((s) => ({ site: s, status: statusFor(s) }));
  log(`${tier}: ok=${results.filter((r) => r.status?.ok).length} partial=${results.filter((r) => r.status?.partial).length} failed=${results.filter((r) => !r.status?.ok).length}`);
  for (const r of results.filter((r) => !r.status?.ok)) log(`  ${r.site.slug}: ${r.status?.error || 'Missing status'}`);
}
progress(true);
log(`Batch finished in ${((Date.now() - started) / 1000).toFixed(1)}s`);
