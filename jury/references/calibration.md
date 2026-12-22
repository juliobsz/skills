# Calibration: the critic against real juries

The critic scores stills and measurements under a strict rubric. A real jury browses the live
site, feels the motion, hears the sound, and doesn't run axe or throttle a phone. The two scales
differ, and this file holds the measured gap.

**This file is for the agent writing the score card, never for the critic.** A critic that knows
the gap scores toward it. The jury scores below appear nowhere in `quality-bar.md` for the same
reason.

## Result: the critic's score does not predict the jury's (December 2026)

A 60-site calibration (`tests/calibration/`, plan and every number in
`docs/adr/0001-jury-calibration.md`) tested whether a fitted formula can turn the critic's
overall into a jury estimate. Each site had a target: a Site of the Day its published overall,
an Honorable Mention 6.5 to 7.2, a nominee that never won below 6.5. Fits were tested by leaving
each of 35 training sites out in turn.

- **No critic setup was good enough to quote.** Answering the same number for every site misses
  the target range by 0.27 on average and lands in the right tier 40% of the time. The best critic
  (Gemini Neon, one run per site) got 0.24 and 54%, still short of the plan's bar (3 in 4 sites
  within 0.3, Sites of the Day within 0.2). GPT 6.3 Astra, alone, with a reference ladder of real
  results, or as the median of three runs, did no better than the constant (0.28 to 0.31).
- **The critic sees quality, but the tiers overlap.** Its average rose from nominee (6.1 to 6.6)
  to Honorable Mention to Site of the Day (6.7 to 7.0), yet single nominees scored 7.1 and single
  winners 5.3. Sites of the Day are close together (7.17 to 8.09, most near 7.4), and much of that
  spread is the noise of 18 integer jury votes.
- **A rerun of the same critic moves its overall by 0.2 to 0.3**, about the size of the gaps
  between tiers.
- The 25 held-out test sites were never scored, so a future attempt can still use them once.

So the card gives **no jury estimate and no band**. The two-site offset below (critic + 1.1) was
never confirmed and is retired.

## Earlier two-site runs (October 2026, kept for history)

Each site was scored with the normal /jury workflow (`shoot.mjs --crawl --nav`, `audit.mjs`,
one fresh critic with the brief from `quality-bar.md`) on Oct 15 2026, a week after its award.
Jury scores are from the site's page on awwwards.com.

| Site of the Day | | Overall | Design | Usability | Creativity | Content |
|---|---|---|---|---|---|---|
| Maria Vasilyeva portfolio, Oct 9 2026 (mariavasilyeva.com) | jury | 7.28 | 7.31 | 7.02 | 7.56 | 7.33 |
| | critic | 6.15 | 6.5 | 5.0 | 7.0 | 6.5 |
| LPAS architecture studio, Oct 10 2026 (lpas.com) | jury | 7.24 | 7.19 | 7.19 | 7.31 | 7.50 |
| | critic | 6.10 | 6.5 | 5.5 | 6.5 | 5.5 |

| Developer areas | | Sem/SEO | Anim | A11y | WPO | Resp | Markup |
|---|---|---|---|---|---|---|---|
| Maria Vasilyeva | jury | 7.20 | 8.00 | 6.40 | 7.60 | 7.40 | 7.00 |
| | critic | 4 | 6.5 | 3 | 6.5 | 5 | 6.5 |
| LPAS | jury | 7.80 | 8.00 | 7.00 | 7.60 | 7.40 | 7.20 |
| | critic | 5 | 5 | 4 | 3.5 | 6 | 4.5 |

Not usable: TWKS (Site of the Day, Aug 2020; jury 7.52). twks.ch has been rebuilt since, so
today's site isn't the one the jury scored.

## What the gap says

- **Overall: the critic ran 1.13 and 1.14 below the jury.** Two sites agree closely, but two is
  few, and both are winners: the gap on weaker sites is not measured.
- **Closest on what both judge from the page:** Design (0.75 below on average) and Creativity
  (0.69 below).
- **Furthest on what only the critic measures:** Accessibility (3.2 below), Semantics/SEO (3.0)
  and WPO (2.6). Juries rarely run axe, tab through a page or throttle a phone; the critic does
  every time. Both winners lost focus on the first Tab, or had no skip link and serious axe
  violations, and the jury still gave Accessibility 6.4 and 7.
- **Animations/Transitions (2.25 below):** the jury watches the motion; the critic sees frames.
- The LPAS critic read `mobile.loaderMs` (29.7 s) as a loader. It was the load event of a 5.3 MB
  page on the throttled phone, since split into `loadMs` and `loaderMs`. That cost it some WPO
  and Usability points, so part of its gap is a reporting bug that is now fixed.

## Using it on a score card

- Report the critic's overall and its scores as scored, on its strict scale. Don't add an offset,
  convert them to a jury number, or name a likely award tier from them.
- Say on the card that the critic's score is not calibrated against real juries, in one line.
- The fix list is the useful output: every fix is real even where a jury would forgive it.
- Don't estimate jury scores for the developer areas either.

## A new attempt

Use the tooling in `tests/calibration/` and follow ADR 0001: fit on the training set first, and
only score the held-out test set once a setup beats the constant there. One-site runs like the
two above can't settle it; the tiers overlap too much.
