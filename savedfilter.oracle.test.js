'use strict';
// Saved-screener parity with stockkar.in PRODUCTION code (2026-10-13).
//
// Owner, 2026-10-13: "Saved filters are not fetching correctly, as we have
// added new filters and changes, can you audit and fix all filters."
//
// The site had added MACD (2026-09-17), quarter-over-quarter trends on the three
// growth meters (09-29), chart presets and a breakout rule (09-28), and on
// 10-13 RSI vs its moving average, Bollinger Bands, the smoothed SMA and ADX.
// The port knew none of it. Screens using MACD, Bollinger Bands or ADX were
// REFUSED by the name guard ("cannot map yet"); worse, RSI-average conditions
// and meter trends rode on names the guard already accepts, so they were
// DROPPED SILENTLY - a wider basket, wrong stocks.
//
// Live captures need a logged-in browser. The expected queries here come from
// scripts/savedfilter-site-oracle.js instead: it runs the Stocklab page's own
// production code headless (applyFilterState -> loadData -> fetchStocks) and
// records the request it sends. The oracle itself is proven: at the site
// commit of 2026-09-09 it reproduces all 69 live captures byte-for-byte
// (savedfilter.parity.test.js holds those captures).
//
// Coverage: all 71 real saved screeners (including the two the capture test
// skips - the site's 13 Sep fix ended that inconsistency) + 30 configs that
// exercise every new card, the way the site saves them.
//
// 2026-10-22, owner: "This filter is not fetching in stockkar algo" (Shakeout
// (EMA), added to Stocklab on 10-20 at site commit 222d0c8). The name guard
// refused every screen using it. Re-pinned at 222d0c8: the 105 earlier queries
// did not move; 10 Shakeout configs added (115 of 115 identical to production).
//
// 2026-11-17, owner: Swing sectors "in stockkar algo in sectors selection" and
// "In saved screener as well". The site added two options inside the Sector
// card (7ee6220, 4726ff7): a saved screen carries swingUniverse and the page
// sends swing=sectors / swing=indices, which the API resolves to today's
// /rotation Swing lists. The port dropped it SILENTLY - with nothing picked by
// hand, the whole universe instead of 78 stocks. Re-pinned at 4726ff7: the
// 115 earlier queries did not move; 13 configs added (7 Swing, 6 for the daily
// EMA 63 / 150 / 400 the site added on 11-11 and 11-17, which ride the
// existing params and needed no change). The catalog (AddFilters.jsx) is
// unchanged since 222d0c8.
//
// 2026-12-24, owner: "I want you to align stocklab all filters as we have
// launched more filters". Since 11-17 the site added 35 company figures, 7
// technicals, 2 volume cards and "Screener list" (45 names the guard refused)
// and changed cards the port knew, which it did not notice: Delivery % and
// Volume Traces with a new way of saying it, extra checks on ROE / ROCE / Debt
// Ratio / RSI, Small / Mid / Large cap on today's edges, monthly averages, the
// saved quarter and range of Quarterly EPS Growth, two-decimal ranges, Price
// Near High at 1% or less. Re-pinned at b1b6579: of the 128 earlier queries 48
// did not move. Added: 189 configs (every figure in every way, every technical
// series, every volume card, every changed setting with odd and clamped
// values) and every card ticked with nothing saved. The catalog and the
// numbers behind the new cards are pinned too, read from the site's own tables.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const rd = require('./rollingdates');
const { buildSavedFilterQuery, savedFilterNeeds, savedFilterGaps, newestQuarter, HANDLED_FILTER_NAMES } = require('./savedfilter-query');
const cards = require('./savedfilter-cards');
const { unknownSavedFilterNames } = require('./savedfilter');

const DIR = path.join(__dirname, 'test', 'fixtures', 'savedfilters');
const ORACLE = JSON.parse(fs.readFileSync(path.join(DIR, '_oracle-queries.json'), 'utf8'));
const DEFAULTS = JSON.parse(fs.readFileSync(path.join(DIR, '_site-defaults.json'), 'utf8'));
const MANIFEST = JSON.parse(fs.readFileSync(path.join(DIR, '_manifest.json'), 'utf8'));
const NEW = JSON.parse(fs.readFileSync(path.join(DIR, '_new-filters-2026-10.json'), 'utf8'));
const NOV = JSON.parse(fs.readFileSync(path.join(DIR, '_new-filters-2026-11.json'), 'utf8'));
const DEC = JSON.parse(fs.readFileSync(path.join(DIR, '_new-filters-2026-12.json'), 'utf8'));
// What the API answers "tonight": levels, series, company-size edges, quarters. Partly
// altered on purpose, so a port that used its built-in numbers would be caught.
const META = JSON.parse(fs.readFileSync(path.join(DIR, '_site-meta.json'), 'utf8'));
const LIVE = { ...DEFAULTS, latestQuarter: newestQuarter(META.quarters) };

// The same inputs the oracle was run with (and the capture test uses).
const CAL = []; const d = new Date((DEFAULTS.latestTradingDate || '2026-09-07') + 'T00:00:00Z');
while (CAL.length < 80) { if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) CAL.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() - 1); }
CAL.reverse();
// day_change=1 only asks for one more column on the page's own table; it filters nothing.
const IGNORE = new Set(['limit', 'offset', 'day_change']);
const asMap = (P) => { const m = {}; for (const k of new Set(P.keys())) if (!IGNORE.has(k)) m[k] = P.getAll(k).sort().join(' | '); return m; };
const portMap = (filters) => {
  const resolved = rd.hasRollingDates(filters) ? rd.resolveRollingFilterDates(filters, { daily: CAL, weekly: [], monthly: [] }) : filters;
  return asMap(buildSavedFilterQuery(resolved, { limit: 20, offset: 0, defaults: LIVE, night: META }));
};
const assertSame = (algo, site) => {
  const onlyAlgo = Object.keys(algo).filter(k => !(k in site));
  const onlySite = Object.keys(site).filter(k => !(k in algo));
  const differ = Object.keys(algo).filter(k => k in site && algo[k] !== site[k]);
  assert.deepEqual(onlyAlgo, [], 'port sends params the site does not: ' + onlyAlgo.map(k => k + '=' + algo[k]).join(', '));
  assert.deepEqual(onlySite, [], 'port misses params the site sends: ' + onlySite.map(k => k + '=' + site[k]).join(', '));
  assert.deepEqual(differ, [], 'values differ: ' + differ.map(k => k + ': port=' + algo[k] + ' site=' + site[k]).join(', '));
};

test('the oracle file covers every real screener and every new-filter config', () => {
  assert.match(ORACLE.siteRef, /^[0-9a-f]{40}$/, 'pinned to an exact site commit');
  for (const m of MANIFEST) assert.ok(ORACLE.queries[m.slug], 'no production query for ' + m.slug);
  for (const c of NEW.concat(NOV, DEC)) assert.ok(ORACLE.queries[c.slug], 'no production query for ' + c.slug);
  for (const name of ORACLE.catalog) assert.ok(ORACLE.queries['bare ' + name], 'no production query for the card ' + name + ' on its own');
  assert.equal(Object.keys(ORACLE.queries).length, MANIFEST.length + NEW.length + NOV.length + DEC.length + ORACLE.catalog.length, 'and nothing left over');
});

for (const m of MANIFEST) {
  test('PRODUCTION ' + m.slug + ' "' + m.name + '"', () => {
    const fx = JSON.parse(fs.readFileSync(path.join(DIR, m.slug + '.json'), 'utf8'));
    assertSame(portMap(fx.filters), asMap(new URLSearchParams(ORACLE.queries[m.slug])));
  });
}
for (const c of NEW.concat(NOV, DEC)) {
  test('NEW FILTERS ' + c.slug + ' - ' + c.name, () => {
    assertSame(portMap(c.filters), asMap(new URLSearchParams(ORACLE.queries[c.slug])));
  });
}

test('a card ticked with nothing saved runs on the values the page starts it on', () => {
  // An old screen can have a card and none of its settings; without this its condition
  // would silently go missing (16 cards did, until 2026-12-24).
  for (const name of ORACLE.catalog) {
    const site = asMap(new URLSearchParams(ORACLE.queries['bare ' + name]));
    assert.doesNotThrow(() => assertSame(portMap({ activeFilters: [name] }), site), name);
  }
});

test('every card the site offers is one the port handles (the site\'s own list at the pinned commit)', () => {
  assert.ok(ORACLE.catalog.length >= 95, 'the list was read: ' + ORACLE.catalog.length + ' cards');
  assert.deepEqual(ORACLE.catalog.filter(n => !HANDLED_FILTER_NAMES.includes(n)), []);
});

test('the numbers behind the new cards are the site\'s own: figures, ways, levels, series, steps', () => {
  const { screeners, ...tables } = ORACLE.tables;
  assert.deepEqual(JSON.parse(JSON.stringify(cards.TABLES)), tables);
  // The list of screeners is NOT copied: the key goes out as saved and the API judges it.
  assert.ok(screeners.length >= 61);
  for (const key of [screeners[0], 'a-screener-added-tomorrow']) {
    assert.equal(portMap({ activeFilters: ['Screener list'], screenerList: key }).screener, key);
  }
});

test('every card the site offers is EXERCISED by at least one verified case', () => {
  // Handling a name proves nothing if no case ever sends it (2026-10-14: EMA
  // Alignment and Form Your Own Chart - Monthly had no case until this test).
  const { normalizeActiveFilterNames } = require('./savedfilter-query');
  const cfgs = MANIFEST.map(m => JSON.parse(fs.readFileSync(path.join(DIR, m.slug + '.json'), 'utf8')).filters).concat(NEW.concat(NOV, DEC).map(c => c.filters));
  const seen = new Set();
  cfgs.forEach(f => normalizeActiveFilterNames(Array.isArray(f.activeFilters) ? f.activeFilters : [], f).forEach(n => seen.add(n)));
  const unexercised = HANDLED_FILTER_NAMES.filter(n => !seen.has(n)
    // legacy spellings and names the site ignores are covered through their mapped / sibling names
    && !['Form Your Own Candle', 'Consolidation – Daily', 'Consolidation – Weekly', 'Consolidation – Monthly', 'RSI 14',
      'Close Price', 'TTM-PE Comparison', 'Consolidation Point - Daily', 'Consolidation Point - Weekly', 'Consolidation Point - Monthly',
      'MA above MA', '% Daily EMA', '% Above Daily EMA', 'Price vs EMA', 'Price vs SMA', 'Price Crossover', 'MA Crossover',
      'Stock Has Fallen', 'Supertrend', 'Fearless Zone'].includes(n));
  assert.deepEqual(unexercised, []);
});

test('the guard now passes MACD, Bollinger Bands, ADX and Shakeout, and still refuses an unknown card', () => {
  assert.deepEqual(unknownSavedFilterNames(['Market Cap', 'MACD', 'Bollinger Bands', 'ADX', 'Shakeout', 'RSI']), []);
  assert.deepEqual(unknownSavedFilterNames(['MACD', 'Some Future Card']), ['Some Future Card']);
});

test('Shakeout (EMA) reaches the query exactly as production sends it', () => {
  const by = Object.fromEntries(NEW.map(c => [c.slug, portMap(c.filters)]));
  // the owner's screen: daily EMA 50, broke below in the last 10 days, back above within 5,
  // above it 20+ days before, green reclaim candle
  assert.equal(by['syn-shakeout-default']['shakeout'], 'daily:50:10:5:20:green:any');
  assert.equal(by['syn-shakeout-both']['shakeout'], 'daily:200:3:1:any:any:10 | weekly:100:30:10:50:green:3');
  assert.equal(by['syn-shakeout-nokey']['shakeout'], 'daily:50:10:5:20:green:any', 'the card on with nothing saved runs its default');
  assert.equal(by['syn-shakeout-bounds']['shakeout'], 'daily:100:10:5:20:any:any', 'refused values fall back; a weekly EMA 200 is Off');
  assert.equal(by['syn-shakeout-partial']['shakeout'], 'daily:100:10:5:20:green:any');
  for (const s of ['syn-shakeout-off', 'syn-shakeout-all-off', 'syn-shakeout-null']) assert.ok(!('shakeout' in by[s]), s + ' sends no shakeout');
});

test('the silent drops are closed: RSI averages, meter trends and chart presets reach the query', () => {
  const by = Object.fromEntries(NEW.map(c => [c.slug, portMap(c.filters)]));
  assert.equal(by['syn-rsi-ma']['rsi_ma'], 'daily:sma14:above:any: | weekly:sma9:any:up:3');
  assert.equal(by['syn-rsi-old-empty']['rsi_range'], 'weekly:40:60', 'an old RSI screen with no range keeps the page default');
  assert.equal(by['syn-growth-trends']['short_term_growth_trend_quarters'], '4', 'an unknown quarter count falls back to 4');
  assert.ok(!('returns_efficiency_trend' in by['syn-growth-trend-off']), 'a trend is sent only while its meter is on');
  assert.ok(by['syn-pattern-preset']['pattern_filters'].includes('"preset":"rising-wedge"'));
  assert.ok(by['syn-pattern-breakout-low']['pattern_filters'].includes('"breakout":false'), 'a shape ending low cannot ask for a breakout');
  assert.equal(by['syn-macd-nokey']['macd_cross'], 'bullish', 'MACD on with nothing saved runs the card defaults');
  assert.equal(by['syn-bb-nokey']['bb'], 'daily:any:up:3:any');
  assert.equal(by['syn-adx-nokey']['adx'], 'daily:25::any::any:any:');
  assert.equal(by['syn-fyoc-orphan']['cb_groups'], 'daily|2025-10-08..2025-10-08|green|75|0|0|5-100|', 'saved candle groups apply even with the card removed, as on the site');
});

test('Swing sectors / Swing indices reach the query exactly as production sends them (2026-11-17)', () => {
  const by = Object.fromEntries(NOV.map(c => [c.slug, portMap(c.filters)]));
  assert.equal(by['syn-swing-sectors']['swing'], 'sectors', 'nothing picked by hand: the Swing list alone, never every stock');
  assert.equal(by['syn-swing-indices']['swing'], 'indices');
  assert.equal(by['syn-swing-both-industries']['swing'], 'indices | sectors');
  assert.equal(by['syn-swing-both-industries']['industry'], 'Airlines | Bank - Private', 'hand-picked industries still go (the API ORs them)');
  for (const s of ['syn-swing-sector-off', 'syn-swing-empty', 'syn-swing-notarray', 'syn-swing-old']) assert.ok(!('swing' in by[s]), s + ' sends no swing');
  // the new daily EMAs ride the existing params
  assert.equal(by['syn-ema-align-63-150-400']['ema_align'], '50>63>150>400');
  assert.equal(by['syn-ema-cross-63-150']['ema_crossovers'], '63-150-gt');
});

test('the company figures, technicals and volume cards reach the query exactly as production sends them (2026-12-24)', () => {
  const by = Object.fromEntries(DEC.map(c => [c.slug, portMap(c.filters)]));
  // one of each shape, spelled out so a wrong pin would be noticed too
  assert.equal(by['dec-fund-order']['fund'], 'de:fy:every::0.5:3 | eps:ttm:level:2.2:: | npm:fy:every:10::3 | pb:now:level::5.899999: | roe:fy:every:15.5::5');
  assert.equal(by['dec-tech-two-cards']['tech'], 'rs_1y:cross:2:3 | rs_3m:held:12:7 | tv:rise:12:10');
  assert.equal(by['dec-vol-all-four']['vol'], 'dl:12:near | pd:down:up:n5 | ud:dlv:0 | vt:second:5:1:10:ab.dl');
  assert.equal(by['dec-rsi-way-two-charts']['tech'], 'rsi_d:cross:12:3 | rsi_w:held:2:10 | tv:now:2:', 'the RSI card\'s extra check rides beside its range');
  assert.equal(by['dec-list']['screener'], 'ema-uptrend-stack');
  // a card saved the old way keeps the old request; the new way replaces it
  assert.equal(by['dec-vol-traces-old']['vol'], undefined);
  assert.equal(by['dec-vol-traces-old']['volume_multiplier'], '4');
  assert.equal(by['dec-vol-dl-level']['delivery_min'], undefined, 'the range left behind by the old card is not sent');
  // what was unticked is gone, whatever it left saved
  assert.deepEqual(Object.keys(by['dec-fund-picks-left-behind']).sort(), ['market_cap_max', 'market_cap_min', 'sort_order']);
});

test('settings that changed on cards the port already knew (2026-12-24)', () => {
  const by = Object.fromEntries(DEC.map(c => [c.slug, portMap(c.filters)]));
  assert.deepEqual([by['dec-size-mid']['market_cap_min'], by['dec-size-mid']['market_cap_max']], ['31234.56', '87654.33'], 'today\'s edges, not the saved range');
  assert.equal(by['dec-size-broken-run']['market_cap_min'], '123.45', 'small + large is no size: the typed range, two decimals');
  assert.equal(by['dec-near-high-1pct']['fall_pct'], '0.01', '1 is 1%, it used to be read as 100%');
  assert.equal(by['dec-near-high-half']['fall_pct'], '0.005');
  assert.equal(by['dec-eps-newest']['quarter'], '202609 vs 202509', 'the list comes newest first');
  assert.equal(by['dec-eps-saved']['eps_growth_min'], '25');
  assert.equal(by['dec-ema-align-monthly']['ema_align_tf'], 'monthly');
  assert.equal(by['dec-de-e3']['de_ratio_max'], '0.5', 'it used to be rounded to a whole number');
});

test('only a screener that uses tonight\'s answers asks for them', () => {
  const needs = (activeFilters, rest) => Object.entries(savedFilterNeeds({ activeFilters, ...rest })).filter(e => e[1]).map(e => e[0]);
  assert.deepEqual(needs(['Market Cap', 'ROE', 'Volume Traces', 'Price vs Delivery', 'Screener list'], { fundFilters: { EPS: { a: 2, b: 2 } }, volFilters: {} }), []);
  assert.deepEqual(needs(['EPS']), ['fundamentals']);
  assert.deepEqual(needs(['Market Cap'], { marketCapSize: ['small'] }), ['capCuts']);
  assert.deepEqual(needs(['Sector'], { marketCapSize: ['small'] }), [], 'the card is not ticked');
  assert.deepEqual(needs(['Traded value'], { techFilters: { 'Traded value': { picks: { tv: { a: 1, b: 1 } } } } }), [], 'levels are the API\'s own');
  assert.deepEqual(needs(['Traded value'], { techFilters: { 'Traded value': { picks: { tv: { v: 5 } } } } }), ['technical'], 'an own number is held to tonight\'s limits');
});

test('nothing that works on the site is refused, and what cannot be translated is', () => {
  const said = (filters, night, defaults) => savedFilterGaps(filters, night === undefined ? META : night, defaults === undefined ? LIVE : defaults);
  // every Stocklab screener of the corpus: the two without a list of cards are a Rotation
  // filter and an old Demand Checker filter, which are not Stocklab screeners at all
  const { notAStocklabScreener } = require('./savedfilter');
  const real = MANIFEST.map(m => ({ slug: m.slug, filters: JSON.parse(fs.readFileSync(path.join(DIR, m.slug + '.json'), 'utf8')).filters }));
  assert.deepEqual(real.filter(c => notAStocklabScreener({ type: 'Custom Filter', filters: c.filters })).map(c => c.slug).sort(), ['5d2e8ef470a9', 'eb324fa3c8d7']);
  const refused = real.concat(NEW, NOV, DEC, ORACLE.catalog.map(n => ({ slug: 'bare ' + n, filters: { activeFilters: [n] } }))).filter(c => said(c.filters).length);
  assert.deepEqual(refused.map(c => c.slug), ['dec-fund-dividend-per-share-fy']);
  // the site shows that one WITHOUT its condition, because tonight's levels cannot be told apart
  assert.match(said(refused[0].filters)[0], /"Dividend per Share".*too close together to tell apart/);
  // each kind of setting the port does not know
  const strange = [
    [['ROA'], { fundFilters: { ROA: { way: 'e7' } } }], [['Debt Ratio'], { fundFilters: { 'Debt Ratio': { way: 'e5' } } }],
    [['Price change'], { techFilters: { 'Price change': { picks: { chg_3y: {} } } } }], [['Traded value'], { techFilters: { 'Traded value': { picks: { tv: { way: 'twice' } } } } }],
    [['Traded value'], { techFilters: { 'Traded value': { picks: { tv: { way: 'held', n: 4 } } } } }], [['RSI'], { rsiWays: { daily: { way: 'twice' } } }], [['RSI'], { rsiWays: { weekly: { way: 'held', n: 99 } } }],
    [['Volume Traces'], { volFilters: { 'Volume Traces': { step: 'third' } } }], [['Volume Traces'], { volFilters: { 'Volume Traces': { step: 'first', size: 4 } } }],
    [['Volume Traces'], { volFilters: { 'Volume Traces': { step: 'first', opts: { first: { n: 7 } } } } }], [['Volume Traces'], { volFilters: { 'Volume Traces': { step: 'second', opts: { second: { m: 7 } } } } }],
    [['Price vs Delivery'], { volFilters: { 'Price vs Delivery': { price: 'jump' } } }], [['Price vs Delivery'], { volFilters: { 'Price vs Delivery': { dlv: 'jump' } } }], [['Price vs Delivery'], { volFilters: { 'Price vs Delivery': { way: 'h40' } } }],
    [['Delivery %'], { volFilters: { 'Delivery %': { vs: 'far' } } }], [['Up days vs down days'], { volFilters: { 'Up days vs down days': { what: 'v90' } } }],
  ];
  for (const [activeFilters, rest] of strange) {
    const out = said({ activeFilters, ...rest });
    assert.equal(out.length, 1, JSON.stringify(rest));
    assert.match(out[0], new RegExp('^"' + activeFilters[0].replace('%', '%') + '" is saved with a setting Stockkar Algo does not know yet'));
    assert.deepEqual(said({ activeFilters: ['Market Cap'], ...rest }), [], 'and only while the card is ticked');
  }
  // tonight's answers that did not come
  const eps = { activeFilters: ['EPS'], fundFilters: { EPS: { a: 2, b: 2 } } };
  assert.match(said(eps, {})[0], /stockkar\.in did not send tonight's/);
  assert.match(said(eps, { fundamentals: { pro: false, guide: {}, metrics: {} } })[0], /Pro members only/);
  assert.deepEqual(said({ activeFilters: ['ROA'], fundFilters: { ROA: { a: 2, b: 2 } } }, {}), [], 'a high / low figure has the site\'s built-in levels');
  assert.match(said({ activeFilters: ['Quarterly EPS Growth'] }, META, { ranges: DEFAULTS.ranges })[0], /newest results quarter/);
  assert.deepEqual(said({ activeFilters: ['Quarterly EPS Growth'], quarterlyEpsQuarter: '202606 vs 202506', quarterlyEpsRange: [10, 50] }, {}, null), []);
});
