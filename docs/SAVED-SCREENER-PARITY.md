# Saved-screener parity with stockkar.in

**Goal:** a saved Stocklab screener gives Stockkar Algo exactly the stocks the website shows.
**Status (2026-12-24, site commit b1b6579):** 412 of 412 cases produce the site's own query: the
owner's 71 saved items, 246 screens covering every card and setting, and each of the 95 cards on
its own.

## How it works

stockkar.in has **no** "stocks for saved filter X" endpoint. Its page downloads the saved
config (`GET /api/saved-filter/slug/<id>`) and its **frontend** translates that into
`GET /api/global-filter/stocks?...` in two layers:

| Site layer | File on the site (read-only for us) | Our port |
|---|---|---|
| config → fetch args | `stockkar-app/app/(main)/stocklab/global-filter/page.jsx` `buildFetchArgsFromFilters` + the state path | `savedfilter-query.js` `buildFetchArgsFromFilters` |
| the cards of the nightly tables → `fund` / `tech` / `vol` | `GlobalFilter/fundamentals`, `technical`, `volume` (`*Registry.mjs`, `*State.mjs`) | `savedfilter-cards.js` |
| fetch args → query params | `stockkar-app/app/components/Services/FetchStocks.js` | `savedfilter-query.js` `fetchStocksParams` |

`server.js` `/saved-filter-stocks` feeds the port the same inputs the page uses:

1. the saved config, with rolling-date descriptors resolved against the live calendars
   (`rollingdates.js`, same rule and same calendars as the site);
2. the page's **live defaults** — `/api/global-filter/filters/ranges` and the *newest* entry of
   `/api/global-filter/available-quarters` (it lists the newest first) — used for any field a
   config lacks. Since 2026-12 Quarterly EPS Growth sends the quarter and range it was saved with;
3. **tonight's answers** (2026-12-24), asked for only by a screener that uses them and kept an hour
   per login: `/api/global-filter/fundamentals/meta` (the market's own levels),
   `/technical/meta` (limits of an own number), and the market caps at ranks 100 / 101 / 250 / 251
   (today's Small / Mid / Large cap edges);
4. `limit`/`offset`.

Where the checked-out `dev` source of the site differs from **production**, production wins.

## The safety net (Algo side)

* **Unknown-filter guard** (`savedfilter.js`): a screener whose `activeFilters` contains a
  name the port does not handle is **refused** — wizard error + Telegram naming the filter —
  never silently dropped into a wider universe.
* **Unknown-setting guard** (`savedFilterGaps`, 2026-12-24): the name guard cannot see a new way,
  series or step on a card it knows. Those are refused by name too, and so is a condition that
  needs an answer stockkar.in did not send.
* **A screener that cannot be read is refused** (2026-12-24): deleted, signed out, no longer Pro, or
  not a Stocklab screener at all (the Rotation page and the old Demand Checker save into the same
  list). Its missing settings used to pass as "no filters" — nearly the whole market.
* **stockkar.in's own reason** is shown when it refuses the stocks ("Fundamental filters are a Pro
  feature"), never "no stocks found".
* **A refusal leaves nothing on the page** (2026-12-24): the table of the screener loaded before it is
  cleared, so its "Use in algo" cannot save those stocks under the refused screener's name.
* **Refresh alerts**: a failed/empty daily basket refresh reaches Telegram once per screener
  per day, with the reason, saying the basket was NOT updated.
* **Tests**: `savedfilter.oracle.test.js` holds the port to today's site (every card, every setting,
  and the site's own tables of levels and steps); `savedfilter.parity.test.js` holds it to the live
  captures of September; `test/savedfilter.endpoint.test.js` runs the real server against a fake
  stockkar.in, from the saved screener to the basket and the alert; `test/savedfilter.page.test.js` runs
  the page's own functions.

## When the site changes or adds a filter

**Use the routine at the end of "Re-check 2026-12-24" below.** The steps here need a logged-in
browser and are kept for a final check by hand.

1. **Add or change the filter on the site** as usual.
2. **Capture the truth** for one saved screener that uses it. In Chrome, logged in:
   DevTools → Network → open `stocklab/global-filter?saved=<slug>` → copy the
   `/api/global-filter/stocks?...` request URL. Also copy the config
   (`GET https://apii.stockkar.in/api/saved-filter/slug/<slug>` in the address bar).
3. **Drop them in**: `test/fixtures/savedfilters/<slug>.json` (`{slug, name, filters}`) and the
   query string under `queries` in `_site-queries.json`. If the ranges/quarters moved, refresh
   `_site-defaults.json` from `/filters/ranges` and `/available-quarters`.
4. `node --test savedfilter.parity.test.js` — it names the exact parameter that differs.
5. Port the change into `savedfilter-query.js` mirroring the site's code (both layers), and add
   the filter's name to `HANDLED_FILTER_NAMES`. Re-run until green. Until that lands, boxes
   refuse screeners using the new filter (guard) instead of trading a wrong basket.

Or ask Claude: "the site added filter X — re-capture and port it"; the capture can be driven
through Chrome in minutes for all screeners at once.

## The durable fix (site side, not done — owner's call)

`GET /api/saved-filter/slug/<id>/stocks` on stockkar.in, resolved by the site's own translator
and returning the same `{count, data}` shape as `/global-filter/stocks`. The Algo already asks
that exact path before it translates anything, so the day it exists every box switches with no
Algo release — also for cards that release does not know — and the port becomes a fallback.
Until then the port + this routine keep parity, measured rather than assumed. (Until 2026-12-24
up to 32 more addresses that do not exist were tried as well, one after another, on every load.)

## Re-check 2026-09-09 — the site shipped its dev branch, parity restored

Stocklab was redesigned (9 groups, **46 filters**, "Create with AI", and a new
**Form Your Own Chart** group = draw-a-pattern). Several places where production had
disagreed with the checked-out `dev` source on 2026-09-08 have now caught up, so the
"production wins" calls made that day were inverted. Measured, then ported:

| Change | Evidence |
|---|---|
| Advanced near-high replaces the legacy path | `52 week high`: `fall_days/fall_pct` → `nh_days/nh_pct/nh_side/nh_when/nh_when_days`. **Real selection difference** — the legacy path ignores side and "when". |
| Demand **start** range is now opt-in | five screeners whose start was `[0,100]` lost `*_start_min/max`; three with a set start kept it |
| Draw-a-pattern is live | `pattern_filters` + forced `sort_by=pattern_similarity`, armed by **either** `Form Your Own Chart - <TF>` or the old `Form Your Own Candle - <TF>` |
| `cb_groups` always has 8 segments | the 8th (candle relationships) is emitted even when empty → a bare trailing `\|` |
| Live default ranges move intraday | `market_cap` went `400.36–1772088.95` → `401.23–1751519.49` inside one session. **Re-capture `_site-defaults.json` in the SAME session as the queries.** |

### Open site bug (not mirrored) — rolling demand windows

For a screener whose demand window is a rolling descriptor (`{rolling:true, back:N}`),
one page load now fires **two contradictory queries**: the results table uses *latest*
score mode with no dates, while the count probe uses *historical* with `start` and `end`
**collapsed to the same day** (`2026-09-08..2026-09-08`) despite the saved 6-day window.
Reproducible across reloads on `6439f387c9c9` and `2bf0495079eb`; both calendars
(`/api/demand/available-dates`, `/valid-trading-dates`) are healthy with 30 dates, so the
resolver is being handed a near-empty calendar, not a missing one.

Those two are listed in `_site-queries.json` `.excluded` and the parity test **skips them by
name with the reason** — parity against a self-inconsistent target proves nothing. Stockkar
Algo keeps resolving rolling dates properly (`rollingdates.js`), which is closer to the
saved intent than what the site currently sends. Re-include them once the site settles.

### Coverage

Of the 46 live filters, 44 are exercised by the corpus. Two gaps were closed by creating
throwaway screeners (`ZZ TEST - EMA Alignment`, `ZZ TEST - FYoChart Daily`); their configs
are still to be folded in — see `_site-queries.json` `.pending`.

## Re-check 2026-10-13 — the October cards, and the site oracle

Owner: "Saved filters are not fetching correctly, as we have added new filters and changes."
Production (`stockkar-app` `origin/main` 6aa0624) had moved on since 20b89e9:

| Site change | What the Algo did before this fix |
|---|---|
| **MACD** card (2026-09-17) | screen REFUSED by the name guard ("cannot map yet") |
| **Bollinger Bands**, **ADX** cards (2026-10-13) | screen REFUSED by the name guard |
| **RSI vs its moving average** on the RSI card (2026-10-13) | condition DROPPED SILENTLY — "RSI" was a known name. Live: 36 stocks with it, 1,184 without |
| **Quarter-over-quarter trend** on the three growth meters (2026-09-29) | DROPPED SILENTLY. Live: 29 with, 1,120 without |
| Chart **presets**; breakout dropped for a shape that ends below its high (2026-09-28) | preset not sent, breakout sent anyway |
| Old RSI screens with no saved range | the page applies its default weekly 40–60; the port sent nothing |
| A drawing whose chart card was removed; candle groups whose candle card was removed | the page still applies both; the port did not |
| Smoothed SMA (`daily_ssma20`…) rows on the SMA cards | already handled (fields pass through `ma_*`) |

All of it is ported (`savedfilter-query.js`, comments name each rule). The silent cases are
the dangerous class: the name guard cannot see a NEW SETTING on a card it already knows.
(A guard on config keys was considered and rejected: the page saves every card's state,
on or off, so every screen saved after a site release would carry the new key and be refused.)

### The site oracle (no login needed)

`scripts/savedfilter-site-oracle.js` mounts the page's real component (`ScreenerPageContent`)
under a tiny hooks runtime, answers its API calls from fixtures, lets it apply the screen
exactly as `?saved=<slug>` does, and records the request its real `fetchStocks` sends. It reads
the site repo with `git show <ref>:<path>` and transpiles in memory with the site's own
TypeScript — nothing in the site repo changes.

* **Proven:** at the site commit of the 9 Sep captures (20b89e9) it reproduces all 69 live
  captures byte-for-byte (`--ref 20b89e9 --captured`).
* **Audit:** `--ref origin/main` compares production's code with the port on all 71 real
  screeners + `_new-filters-2026-10.json` (30 configs, every new card and its edge cases).
  2026-10-13: 101 identical after the port (21 different before).
* **Pinned:** `_oracle-queries.json` holds production's query for all 101 (site commit
  recorded); `savedfilter.oracle.test.js` holds the port to it without needing the site repo.

### The routine now (replaces the 10-minute routine's steps 2–4 when the site repo is at hand)

1. `git -C <stockkar-app> fetch` (read-only for the site).
2. `node scripts/savedfilter-site-oracle.js --site <stockkar-app> --ref origin/main --configs test/fixtures/savedfilters/_new-filters-2026-10.json`
   — it names every parameter that differs per screener.
3. For a new card, add configs to the `_new-filters-*.json` set the way the page saves them
   (its `buildCurrentFilterState` shape), port the change, re-run until 0 different, then
   regenerate `_oracle-queries.json` with `--json` (and update `siteRef`).
4. A live capture (logged in) remains the final word; the oracle replaces it for day-to-day parity.

## Re-check 2026-10-22 — Shakeout (EMA)

The site added the **Shakeout (EMA)** card on 2026-10-20 (site commit `222d0c8`, the only
commit since `6aa0624`). The name guard refused every screen using it — "This filter is not
fetching in stockkar algo" (owner, 2026-10-22).

* The page saves `shakeoutFilter` as `{daily, weekly}` (`ema` "" is Off; the card starts on
  daily EMA 50) and sends one `shakeout=<tf>:<ema>:<broke>:<back>:<above|any>:<candle|any>:<depth|any>`
  per timeframe that has an EMA. Values the API would refuse fall back to the card's row
  default (a weekly EMA 200 turns the tab Off).
* Ported verbatim (`normalizeShakeout`, `buildShakeoutTokens`, the state path's default,
  `fetchStocks`' `shakeout` params); 10 configs added to `_new-filters-2026-10.json`.
  Oracle at `222d0c8`: **115 of 115 identical** — the 105 earlier queries did not move.
* Live: the owner's screen (daily EMA 50, the card's defaults) returns **7 stocks** with the
  Algo's query, as the site showed; 2,145 without the filter.

## Re-check 2026-12-24 — 45 new cards, and changes to the ones we knew

Owner: "I want you to align stocklab all filters as we have launched more filters." Production
(`stockkar-app` `origin/main` b1b6579, 23 Dec) against the last pin (4726ff7, 17 Nov):

| Site change | What a box on 3.30.9 does |
|---|---|
| **35 company figures** (margins, growth, debt, cash flow, valuation, dividend, bank figures) | screen REFUSED by the name guard |
| **7 technicals** (time above / slope of the EMA, strength vs Nifty, price change, 52-week low, usual daily move, traded value) | REFUSED |
| **Price vs Delivery**, **Up days vs down days** | REFUSED |
| **Screener list** (61 lists of the Screeners page inside Stocklab) | REFUSED |
| **Volume Traces** and **Delivery %** got a new card under the same name | the new settings DROPPED, the old ones left in the config sent instead |
| Extra checks on **ROE / ROCE / Debt Ratio** ("each of the last 3 years") and **RSI** ("held for 5 sessions") | DROPPED SILENTLY |
| **Small / Mid / Large cap** open on today's edges | the range of the day it was saved |
| **Quarterly EPS Growth** sends the saved quarter and range | sent its own: the *oldest* quarter listed, any growth from 1% |
| Two decimals on every range; **Debt Ratio** 0.5 | rounded to whole numbers: "up to 0.5" became "up to 0" |
| **Price Near High** at 1% or less | 1% was read as 100% |
| **EMA Alignment** and averages on the monthly chart | the timeframe DROPPED |

Of the 128 earlier queries, 80 changed at this commit. After the port: **412 of 412 identical**.
Every `fund` / `tech` / `vol` token the port produced was also accepted by the API's own parsers.

* **New cards need Pro.** The API answers 401 / 403 for `fund`, `tech`, `vol` and `screener` without a
  signed-in Pro login. The algo's own token is used; `preview=1` is never sent.
* **Not on Stocklab yet:** the API already has a `pa` (Price Action) parameter. The site offers no
  card for it, so there is nothing to port; a screen that has one is refused by name.
* **Switches:** production is built with every new card on and `NEXT_PUBLIC_VOLUME_PLAYS` off (read
  from the public JavaScript on 24 Dec).

Deliberate differences from the page, all on the side of not trading a wrong list:

1. A screener key the site has retired or not yet offered goes out as saved and the API refuses it
   ("Unknown screener"). The page ignores it and shows everything else.
2. A setting the page would read as the card's default, because this release does not know it, is refused.
3. A pick on the market's own levels is refused on a night they cannot be told apart. The page
   leaves that condition out.

### The routine now

1. `git -C <stockkar-app> fetch` (read-only for the site).
2. Run these side by side (about 15 s). Each names every parameter that differs, and exits 1 if any does:
   ```
   node scripts/savedfilter-site-oracle.js --site <stockkar-app> --configs <FX>/_new-filters-2026-10.json --configs <FX>/_new-filters-2026-11.json
   node scripts/savedfilter-site-oracle.js --site <stockkar-app> --no-real --configs <FX>/_new-filters-2026-12.json
   node scripts/savedfilter-site-oracle.js --site <stockkar-app> --no-real --bare
   node scripts/savedfilter-site-oracle.js --site <stockkar-app> --ref 20b89e9 --captured
   ```
   `<FX>` = `test/fixtures/savedfilters`. `--bare` ticks each card with nothing saved; the last one proves
   the script itself against the live captures of September.
3. Port what differs, add screens for a new card to a `_new-filters-*.json`, re-run until 0 differ.
4. Re-pin: run the first three with `--pin <file>` and put their `queries` together in
   `_oracle-queries.json` (with `siteRef`, `catalog` and `tables`, which are the same in all three).
   `savedfilter.oracle.test.js` then names any figure, way, series or step the port has wrong.
5. What the API answers "tonight" is `_site-meta.json`. Some of its numbers are altered on purpose, so a
   port that used its built-in ones would be caught. Refresh it when the API's registry changes.
