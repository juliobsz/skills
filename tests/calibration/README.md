# Calibration

Tooling that measures how far /jury's critic lands from real Awwwards juries, so the score card
can turn the critic's strict score into a jury estimate. It is for maintainers and does not ship
with the skill. Results go in `jury/references/calibration.md`.

The calibration targets one critic setup: **GPT 6.3 Astra at medium reasoning effort** (Opus 5.5, then Gemini Neon, at
medium effort until 2026-12-21, see the ADR). A different model or
effort has a different gap, so runs on other setups don't mix with these. The plan, the sample
and the success criteria are in [ADR 0001](../../docs/adr/0001-jury-calibration.md).

## What Awwwards publishes

- **Sites of the Day** show the jury's averages and every juror's vote (about 18 jurors, integer
  votes per category), plus a developer award with 5 jurors. These are the only public jury
  numbers.
- **Honorable Mentions and nominees** show community votes only, which run high (5 to 9.5) and
  are not used. Their award is still a label: Honorable Mention, or nothing.
- Awards land weeks after nomination. Badges appear around day 28, and a Site of the Day can come
  at day 41, so a nominee without a badge only counts as "never won" after 35 days.

## Steps

1. **Dataset** (`scrape.mjs`, no model tokens): recent Sites of the Day with jury and developer
   votes, plus Honorable Mentions and settled nominees as labels, each with niche and technology
   tags. Writes `data/sites.json`.

   ```bash
   node tests/calibration/scrape.mjs --weeks 10 --hm 60 --nominees 60
   ```

   One request at a time with a 1.5 s pause, site pages cached in `data/cache/`, within what
   awwwards.com's robots.txt allows. `--refresh` refetches cached pages.

2. **Evidence** (no model tokens): audit server HTML first, then capture each sampled site.

   ```bash
   node tests/calibration/sample.mjs --seed 1 --sotd 24 --hm 18 --nominees 18
   node tests/calibration/shoot-all.mjs --dry-run
   node tests/calibration/shoot-all.mjs --fresh --jobs 1 --timeout 1500 --budget 600 --swap-rounds 2
   ```

   The sampler balances niche, technology and SOTD score bins, holding out 25 of 60 sites.
   Eight ordered reserves per tier replace failures automatically, preserving the split;
   replacements and reasons stay in `sample.json`. `lpas` and `maria-vasilyeva-portfolio`
   stay in training. The runner saves replacement rounds so restarts resume them.
   Use `node tests/calibration/sample.mjs --replace slug1,slug2 --reason "maintenance page"`
   to replace invalid captures with the same reserves and move their evidence to `data/evidence-swapped/<slug>/`; it refuses while a capture batch is running.

   Children run from `~/.cache/jury`. Use **1** job for calibration: parallel captures skew
   phone/FPS measurements. The 1500 s site timeout covers both scripts and kills their process
   tree; `--budget 600` limits new shoot page types. Successful statuses are skipped unless
   `--refresh`; `--only slug1,slug2` and `--limit n` select a subset, including its replacements.
   `--fresh` archives evidence as `data/evidence-old-<timestamp>` and resets progress without
   reshuffling the sample. `--dry-run` prints paths, order and child flags without changing files.
   A PID lock prevents overlap and clears stale locks on restart.

   Each `data/evidence/<slug>/` contains `shots/summary.json`, `shoot.txt`, `audit.txt` and
   `status.json`. A shot `home` entry defines `ok`; timeouts, nonzero shoot exits or incomplete
   pages can still be `ok` with `partial:true`. Statuses count and name shot, skipped and failed
   pages. Audit exit 1 is a finding. `data/progress.json` tracks live progress and tier totals;
   `data/shoot.log` records each site and swap round. When detaching, redirect the console to
   separate files to avoid duplicating the runner's append-only log.
3. **Packet** (no model tokens): contact sheets and compact metrics per site.

   ```bash
   cd ~/.cache/jury && node <repo>/tests/calibration/packet.mjs [--only slug1,slug2]
   ```

   For each shot page, `data/packet/<slug>/` gets `<page>-view.jpg` (first screen large, phone,
   reduced motion, a spread of scroll frames) and `<page>-interact.jpg` (hover pairs, page
   transition, keyboard focus), each frame captioned with its file name so citations still
   work. `metrics.json` holds every report.json without its file list, `audit.txt` is copied,
   and `brief.md` is the /jury critic brief pointed at the packet. A packet is about 1.5 MB and
   8 sheets, against about 16 MB and 130 frames of full evidence.
4. **Critic** (model tokens): one fresh GPT 6.3 Astra critic per site, reading the packet. `ladder.mjs` writes
   the reference-ladder briefs for the section 7 A/B; `fit.mjs --critic <dir>` fits either arm.
5. **Fit and test**: fit the critic-to-jury mapping on a training set; measure once on a held-out
   set nobody tuned against.

`data/` stays out of git: the cached pages and screenshots are other people's work. Commit the
tooling and the conclusions, not the copies.
