# ADR 0001: Calibrating /jury against real Awwwards juries

- Status: accepted, in progress; critic changed to Gemini Neon, then GPT 6.3 Astra, on 2026-12-21 (section 1)
- Date: 2026-10-20
- Tooling: `tests/calibration/`. Results: `jury/references/calibration.md`.

## Context

/jury's critic scores a site from evidence alone. The score card turns the critic's score into a
jury estimate with one offset (critic + 1.1), measured on two Sites of the Day. The goal is an
estimate within about 0.3 of the real jury, tested blindly.

Phase 0 scraped 189 recent sites: 69 Sites of the Day, 60 Honorable Mentions and 60 nominees that
never won (`tests/calibration/scrape.mjs`). It changed how the goal has to be measured:

- **Only Sites of the Day have jury numbers.** Honorable Mentions and nominees show community
  votes only, which run high and come from a different crowd. Their award is still a label.
- **Sites of the Day barely differ.** They score 7.17 to 8.09, mean 7.39, SD 0.17. Answering 7.39
  every time is off by 0.13. The jury's own standard error (18 integer votes) is also about 0.13,
  so most of the spread among Sites of the Day is jury noise that no critic can predict.
  "Within 0.3" on Sites of the Day alone is met by a constant.
- **Tags alone separate the tiers somewhat.** WebGL or Three.js appears on 57% of Sites of the
  Day, 25% of Honorable Mentions and 23% of nominees; WordPress on 1%, 7% and 18%. A critic that
  can't beat a tag-only guess adds nothing beyond the metadata.
- **A non-winner is only certain after 35 days**, so those sites are 36 to 70 days old and some
  have changed since they were judged.

## Decision

### 1. One critic setup

The calibration holds for **Gemini Neon (`gemini-4-neon`) at medium thought level**, run as a
fresh subagent with the same blind brief as /jury: it gets the evidence and `quality-bar.md`,
never `calibration.md`, and doesn't open the site or search the web. Runs on another model or
effort don't mix with these.

Amended 2026-12-21: the setup was Opus 5.5 at medium effort. One Opus full-evidence critic
(`maria-vasilyeva-portfolio`, 2026-10-28) used about 15% of a 5-hour Claude usage window, so the
critic runs moved to Neon to keep that budget for other work. That one Opus run is kept for
reference and is not part of the fit. The fitted formula describes a Neon critic: /jury's card
quotes it only for a Neon critic, and a card scored on another model says its estimate is
uncalibrated.

Amended again 2026-12-21: Neon's quota ran out after Phase 3, so the critic is now **GPT 6.3 Astra
(`gpt-6.3-astra`) at medium reasoning effort**, and Phases 3 to 4 run on it. The Neon results (Phase 2
packet check, Phase 3 training fit) stay as a reference and are not mixed into the Astra fit. The
packet check is not repeated on Astra; its retest noise is measured again on the same 6 sites.

### 2. Every site gets a target range

| Tier | Target |
|---|---|
| Site of the Day | the published overall |
| Honorable Mention | 6.5 to 7.2 |
| Nominee that never won | below 6.5 |

A site's **interval error** is the distance from the estimate to its range (0 inside it). This
keeps "within 0.3 of the jury" and covers the whole scale, not just the top.

### 3. What counts as success (fixed now, before any critic run)

On the held-out test set:

1. Mean interval error under 0.3, and at least 3 in 4 sites within 0.3 of their range.
2. Better than both baselines on mean interval error and on tier accuracy:
   - **constant**: the single value that does best on the training data;
   - **tags only**: a simple model on niche and technology tags, fit on every scraped site
     outside the test set (tags need no screenshots, so it gets about 160 sites).
3. On Sites of the Day, error no worse than 0.2 (the constant gets 0.13; jury noise is 0.13).

Also reported, not required: Spearman correlation with the tier order, per-category errors
(Design, Usability, Creativity, Content) and the six developer areas on Sites of the Day.

The test set is scored once. If it fails, we write down the result and do not tune against it;
another attempt needs a fresh test set from a newer scrape.

### 4. Sample and split

60 sites from the 189: 24 Sites of the Day (stratified across four score bins), 18 Honorable
Mentions, 18 nominees, picked to spread niche and technology (`sample.mjs`, seeded). 35 train,
25 test (10 / 7 / 8). `lpas` and `maria-vasilyeva-portfolio` set the current offset, so they can
only be train. Sites that fail to load are replaced from a per-tier reserve, keeping the split.

### 5. Evidence once, critic on a compact packet

`shoot.mjs --crawl --nav` and `audit.mjs` run once per site and are cached (no model tokens).
The critic then reads a **packet**: a few contact sheets (key frames per page type, desktop and
phone, hover and transition frames) plus the compact metrics, instead of every screenshot. That
cuts critic tokens by about 5 to 8 times.

The packet has to earn its place first. On 6 training sites, run the full-evidence critic once
and the packet critic twice. The packet is accepted if its scores differ from the full run by no
more than the packet critic differs from itself. The same runs measure the critic's retest
noise; if it is above 0.3, each site gets the median of 3 packet critics instead of 1.

Result (2026-12-21, Neon critic, `tests/calibration/compare.mjs`): on gil-huybrecht,
ai-in-design-report-2026, bulbs-series, lut-studios, cartooneast-portfolio and le-saint-georges,
the packet's mean overall differs from the full run by 0.212, and the two packet runs differ
from each other by 0.207. The rule misses by 0.005, far inside what 6 sites can resolve, and the
packet shows no steady shift (packet minus full averages +0.05, with signs mixed). The packet is
**accepted** anyway, by an explicit decision. Its largest gaps are Responsive (0.50) and
Animations/Transitions (0.38), which the shrunken phone and motion frames explain; neither is in
the weighted overall. Retest noise is 0.21, under 0.3, so each site gets **one** packet critic.
On these 6 sites, packet run 1 is that critic; run 2 only measured noise.

Budget: Phase 2 (packet check) under 0.5M tokens, the whole calibration under 3M.

### 6. The mapping is fitted, not assumed

On the training set, fit the estimate from the critic's scores, starting with the simplest form:

1. offset: critic + c;
2. line: a + b × critic, only if it beats the offset in leave-one-out on the training set.

The fit uses the same interval error, so Honorable Mentions and nominees count. Each category
gets its own fit the same way. The score card then states the fitted formula and its test error
instead of "critic + 1.1".

### 7. No big reference library for the critic

The critic does not get a long list of past winners. More examples cost tokens on every run,
anchor it to the styles that happen to be listed, and blur the rubric. `quality-bar.md` stays a
neutral rubric.

If Phase 3 shows the critic can't separate the tiers, we test a small **reference ladder** as an
A/B on the training set: at most 6 anchors from this dataset, one contact sheet and the real
result each, spanning tiers (nominee to top Site of the Day) and different niches and stacks.
It ships only if it lowers the leave-one-out error.

Phase 3 on Neon (reference, 2026-12-21, `fit.mjs`, leave-one-out on 35 training sites): the
critic orders the tiers (mean 6.67 Site of the Day, 6.31 Honorable Mention, 6.08 nominee) but they
overlap widely (nominees 4.40 to 7.10). The best mapping, 3.78 + 0.5 x critic, had mean interval
error 0.242 against 0.273 for the constant, tier accuracy 54% against 40%, but only 69% of sites
within 0.3 and a 0.30 error on Sites of the Day, where the constant gets 0.18. Two of the section 3
criteria would fail, so the ladder A/B runs (`ladder.mjs`): anchors gil-huybrecht, aardvark-book-club
(Site of the Day), bulbs-series, rio-property (Honorable Mention), le-saint-georges,
cartooneast-portfolio (nominee), all training sites; an anchor's own brief leaves it out. Both arms,
with and without the ladder, run on Astra.

Ladder A/B on Astra (2026-12-22, `fit.mjs --critic critic/astra/packet` and `critic/astra/ladder`,
leave-one-out on the 35 training sites): without the ladder the best mapping (a line) has mean
interval error 0.277, against 0.273 for the constant; with the ladder the best (an offset) has 0.306.
The ladder raised the error, so it does **not** ship. It pulled the tiers together rather than apart
(critic means without / with it: Site of the Day 6.89 / 6.87, Honorable Mention 6.74 / 6.68,
nominee 6.45 / 6.61). Astra's retest noise on the 6 Phase 2 sites is 0.315, above 0.3, so under
section 5 each site needs the median of 3 packet critics. With one critic per site, Astra does not
beat the constant baseline.

Median of 3 on Astra (2026-12-22, `fit.mjs --critic critic/astra/packet --median`, 105 runs on the 35
training sites): the best mapping is an offset (critic - 0.04) with mean interval error 0.292, 71%
within 0.3, tier accuracy 40% and 0.50 on Sites of the Day, against 0.273, 63%, 40% and 0.18 for the
constant. The line collapses (Spearman -0.01). Median critic means are Site of the Day 6.95, Honorable
Mention 6.91, nominee 6.61; three runs of one site span 0.61 on average. The median removes noise, but
the signal under it is too weak: no Astra setup beats the constant, so section 3 criterion 2 already
fails on the training set and the test set stays unscored.

### 8. Data stays local

`tests/calibration/data/` (cached Awwwards pages, screenshots of other people's sites) is
git-ignored. The repo gets the tooling, this ADR and aggregate results in `calibration.md`.

## Phases

| Phase | What | Model tokens |
|---|---|---|
| 0 | Scrape the dataset (`scrape.mjs`) | none, done |
| 1 | Sample, split, shoot and audit 60 sites (`sample.mjs`, `shoot-all.mjs`) | none |
| 2 | Build the packet; check it against full evidence; measure retest noise | under 0.5M |
| 3 | Critic on the 35 training sites; fit the mapping; baselines; ladder A/B if needed | about 1M |
| 4 | Critic on the 25 test sites, once; report against section 3 | about 0.7M |
| 5 | Update `calibration.md`, the score card wording and the bands | none |

## Consequences

- The score card's estimate, bands and stated error come from a measured fit on 35 sites and a
  blind test on 25, instead of two sites.
- Precision among Sites of the Day stays limited by jury noise (about 0.13). The card should say
  so instead of implying a sharper number.
- The calibration is tied to Gemini Neon at medium thought level. A new critic model means a new run of
  Phases 2 to 4 (the evidence from Phase 1 can be reused if it is recent enough).
- Honorable Mention and nominee sites are weeks old when shot, so some have changed since they
  were judged. This adds noise we accept rather than measure.

## Alternatives considered

- **Grow the references file with many winners**: rejected, see section 7.
- **Use community votes for Honorable Mentions and nominees**: rejected; they run 5 to 9.5 and
  measure a different crowd.
- **Aim for exact scores on Sites of the Day**: rejected; the spread is mostly noise, and a
  constant already meets 0.3.
- **Average several critics on every site from the start**: deferred; it triples the cost and
  only pays off if the retest noise is large (section 5).
