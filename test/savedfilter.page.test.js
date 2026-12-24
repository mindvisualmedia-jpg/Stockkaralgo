'use strict';
// test/savedfilter.page.test.js - THE SCREENER PAGE AND ITS "USE IN ALGO" BUTTON.
//
// 2026-12-24: a refused screener loads nothing, but the page kept the table of the screener
// loaded before it, "Use in algo" button included. One press made an algo with the refused
// screener's name and another screener's stocks. The other tabs always emptied the table first.
// 2026-12-25: the same wrong pair with nothing refused, on every tab. The button took the
// stocks loaded LAST, but the name, tab, slug and gid of whatever the dropdown and the tab
// showed NOW: changing either one after loading was enough. The algo scanned one screener's
// stocks under another's name until the morning refresh, which re-reads that slug.
// This file runs the REAL functions from index.html against a small fake page.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
// A top-level function, from its first line to the first closing brace in column 0.
function fnSource(name) {
  let i = html.indexOf('\nfunction ' + name + '(');
  if (i < 0) i = html.indexOf('\nasync function ' + name + '(');
  assert.ok(i >= 0, name + ' is defined in index.html');
  return html.slice(i + 1, html.indexOf('\n}', i + 1) + 2);
}
// A one-line top-level declaration.
function lineSource(start) {
  const i = html.indexOf('\n' + start);
  assert.ok(i >= 0, start + ' is in index.html');
  return html.slice(i + 1, html.indexOf('\n', i + 1));
}
const REAL = ['escapeHtml', 'fetchSavedFilterStocks', 'clearLoadedScreener', 'renderSavedStocksTable', 'renderScreenerTable', 'screenerMonogram',
  'screenerSymbolKey', 'currentScreenerName', 'getSelectedScreenerUrl', 'getSavedScreenerUrl', 'getSavedUrlKey', 'configureAlgoFromScreener',
  'sourceAllowed', 'switchTab', 'fetchScreener', 'fetchWatchlistStocks', 'normalizeScreenerRows', 'fetchGsheetTab'];
// Each tab's dropdown, and what Fetch runs there.
const TABS = {
  saved: ['saved-select', 'fetchSavedFilterStocks'],
  builtin: ['builtin-select', 'fetchScreener'],
  watchlist: ['watchlist-select', 'fetchWatchlistStocks'],
  gsheet: ['gsheet-tab-select', 'fetchGsheetTab'],
};

const GOOD = [{ symbol: 'INFY', market_cap: 600000 }, { symbol: 'TCS', market_cap: 1200000 }];
// answer(route, body) is what the box's server says; names = the saved dropdown, slug -> name,
// or lists = the dropdowns of all four tabs (LISTS below).
function makePage(answer, names, lists) {
  const els = {}, alerts = [], links = {};
  const el = (id) => (els[id] = els[id] || { id, innerHTML: '', value: '', disabled: false, style: {} });
  const lines = lists || { saved: Object.entries(names).map(([value, name]) => ({ line: { value, text: name, dataset: { name } } })) };
  for (const [tab, [id]] of Object.entries(TABS)) {
    const options = (lines[tab] || []).map(s => s.line);
    Object.assign(el(id), { options, selectedIndex: 0, value: options.length ? options[0].value : '' });
  }
  const ctx = {
    console: { log() {}, error() {} }, String, Number, Array, Object, JSON, Set, Date, Promise,
    window: {}, document: { getElementById: el, querySelectorAll: () => [] }, alert: (m) => alerts.push(m),
    localStorage: { getItem: (k) => links[k] || null, setItem: (k, v) => { links[k] = v; } },
    api: async (route, body) => answer(route, body), cfg: () => ({ skToken: 'T' }),
    populateSectorIndustryFilters() {}, updateAlgoSourceInfo() {}, goPage() {},
    _entFeatures: ['stockkar', 'gsheet'], _gsheetTabs: (lines.gsheet || []).map(s => ({ gid: s.algo.gid, name: s.algo.name })),
  };
  vm.createContext(ctx);
  vm.runInContext('var activeTab = "saved", screenerData = [], algoSourceStocks = [], algoSourceMeta = null, currentScreenerSourceMeta = null, _gsheetTabName = "", _gsheetTabGid = null;\n'
    + [lineSource('const SOURCE_NEEDS = '), lineSource('let _scrLoaded = '), ...REAL.map(fnSource)].join('\n'), ctx);
  const pick = (value, tab) => { const sel = el(TABS[tab][0]); sel.selectedIndex = sel.options.findIndex(o => o.value === value); sel.value = value; };
  return {
    alerts, links, result: () => el('screener-result').innerHTML, status: () => el('fetch-status').innerHTML, button: el('btn-fetch'),
    // The name above the table, as the browser shows it.
    title: () => (/ from "([^"]*)"/.exec(el('screener-result').innerHTML) || ['', ''])[1].replace(/\s+/g, ' ').trim(),
    open: (tab) => ctx.switchTab(tab), pick,
    fetch(value, tab = 'saved') { ctx.switchTab(tab); pick(value, tab); return ctx[TABS[tab][1]](); },
    // Press the button: what the algo is made of (null: nothing was used yet).
    useInAlgo() {
      ctx.configureAlgoFromScreener();
      const m = ctx.algoSourceMeta;
      return m && { name: m.name, tab: m.tab, slug: m.slug, gid: m.gid, stocks: Array.from(ctx.algoSourceStocks, s => s.symbol || s.Symbol) };
    },
  };
}

const WHY = 'Screener "Old" could not be opened on stockkar.in: Filter not found - it may have been deleted there. Stocks NOT loaded, so a wrong universe is never traded.';
const NAMES = { good: 'Good', bad: 'Old' };
const GOOD_ALGO = { name: 'Good', tab: 'saved', slug: 'good', gid: null, stocks: ['INFY', 'TCS'] };
const goodThen = (bad) => (route, body) => (body.filterId === 'good' ? { ok: true, data: GOOD } : bad());

test('a screener that does not load leaves nothing to use in an algo', async () => {
  const cases = {
    'refused, with the reason': [() => ({ ok: false, error: WHY }), /Filter not found - it may have been deleted there/],
    'no stocks today': [() => ({ ok: true, data: [] }), /No stocks found in this screener/],
    'the box did not answer': [() => { throw new Error('Failed to fetch'); }, /Failed to fetch/],
  };
  for (const [what, [bad, says]] of Object.entries(cases)) {
    const p = makePage(goodThen(bad), NAMES);
    await p.fetch('good');
    assert.match(p.result(), /INFY[\s\S]*TCS/);
    assert.match(p.result(), /Use in algo/);
    assert.deepStrictEqual(p.useInAlgo(), GOOD_ALGO, 'a screener that loads is used as before');
    await p.fetch('bad');
    assert.match(p.status(), says, what);
    assert.equal(p.result(), '', what + ': the other screener\'s table is gone, button and all');
    assert.deepStrictEqual(p.useInAlgo(), GOOD_ALGO, what + ': never the new name on the old stocks');
    assert.deepEqual(p.alerts, ['Fetch a screener first.'], what);
    assert.equal(p.button.disabled, false, what + ': it can be tried again');
  }
});

test('the old table is gone while the next screener is still loading', async () => {
  let answer;
  const p = makePage(goodThen(() => new Promise(r => { answer = r; })), NAMES);
  await p.fetch('good');
  const loading = p.fetch('bad');
  assert.equal(p.result(), '');
  assert.equal(p.useInAlgo(), null);
  answer({ ok: true, data: [{ symbol: 'DLF' }] });
  await loading;
  assert.deepStrictEqual(p.useInAlgo(), { name: 'Old', tab: 'saved', slug: 'bad', gid: null, stocks: ['DLF'] });
});

test('the same when the screener has a pasted link', async () => {
  const p = makePage((route, body) => (route === '/fetch-direct-url' ? { ok: false, error: 'Link refused' } : goodThen(() => assert.fail('the link is used'))(route, body)), NAMES);
  p.links.sc_url_bad = 'https://apii.stockkar.in/api/global-filter/stocks?limit=1';
  await p.fetch('good');
  await p.fetch('bad');
  assert.match(p.status(), /Link refused/);
  assert.equal(p.result(), '');
  assert.equal(p.useInAlgo(), null);
});

test('names and reasons are shown as text, never run as markup', async () => {
  const nasty = '<img src=x onerror=alert(1)>';
  for (const link of [false, true]) {
    let ok = true;
    const p = makePage(() => (ok ? { ok: true, data: GOOD } : { ok: false, error: 'Screener "' + nasty + '" no' }), { good: nasty });
    if (link) p.links.sc_url_good = 'https://apii.stockkar.in/api/global-filter/stocks?limit=1';
    await p.fetch('good');
    assert.match(p.status(), /2 stocks from "&lt;img/, 'link: ' + link);
    assert.doesNotMatch(p.status() + p.result(), /<img/, 'link: ' + link);
    ok = false;
    await p.fetch('good');
    assert.match(p.status(), /&lt;img.* no/, 'link: ' + link);
    assert.doesNotMatch(p.status(), /<img/, 'link: ' + link);
  }
});

// ---- the algo is the screener whose stocks are in the table (2026-12-25) ----
// Two screeners on every tab: the line in its dropdown, and what an algo made from it carries.
// The lines as the real lists have them: a name typed on stockkar.in with spaces too many (the
// browser closes them up in the line, data-name keeps them), a watchlist's line ends in its
// count, a sheet's value is only the tab's place in the list.
const LISTS = {
  saved: [
    { line: { value: 'swing', text: 'Swing setup', dataset: { name: 'Swing  setup ' } }, algo: { name: 'Swing setup', tab: 'saved', slug: 'swing', gid: null, stocks: ['INFY', 'TCS'] } },
    { line: { value: 'breakout', text: 'Breakout', dataset: { name: 'Breakout' } }, algo: { name: 'Breakout', tab: 'saved', slug: 'breakout', gid: null, stocks: ['DLF'] } },
  ],
  builtin: [
    { line: { value: 'retail-trap', text: 'Retail Trap', dataset: {} }, algo: { name: 'Retail Trap', tab: 'builtin', slug: 'retail-trap', gid: null, stocks: ['SBIN', 'ITC'] } },
    { line: { value: 'volume-dead', text: 'Volume Dead', dataset: {} }, algo: { name: 'Volume Dead', tab: 'builtin', slug: 'volume-dead', gid: null, stocks: ['LT'] } },
  ],
  watchlist: [
    { line: { value: 'w1', text: 'My list (2)', dataset: { name: 'My list' } }, algo: { name: 'My list', tab: 'watchlist', slug: 'w1', gid: null, stocks: ['TITAN', 'TRENT'] } },
    { line: { value: 'w2', text: 'Banks (1)', dataset: { name: 'Banks' } }, algo: { name: 'Banks', tab: 'watchlist', slug: 'w2', gid: null, stocks: ['AXISBANK'] } },
  ],
  gsheet: [
    { line: { value: '0', text: 'Momentum', dataset: {} }, algo: { name: 'Momentum', tab: 'gsheet', slug: 'gsheet:Momentum', gid: '178', stocks: ['BEL', 'HAL'] } },
    { line: { value: '1', text: 'Results', dataset: {} }, algo: { name: 'Results', tab: 'gsheet', slug: 'gsheet:Results', gid: '0', stocks: ['PFC'] } },
  ],
};
const LINK = 'https://apii.stockkar.in/api/global-filter/stocks?screener=';
// The box answers with the stocks of the screener it was ASKED for.
function box(route, body) {
  const [tab, slug] = {
    '/saved-filter-stocks': ['saved', body.filterId],
    '/fetch-direct-url': ['saved', String(body.url).replace(LINK, '')],
    '/fetch-screener': ['builtin', body.slug],
    '/watchlist-stocks': ['watchlist', body.watchlistId],
    '/gsheet/preview': ['gsheet', 'gsheet:' + body.name],
  }[route];
  const { stocks } = LISTS[tab].find(s => s.algo.slug === slug).algo;
  if (tab === 'gsheet') return { ok: true, symbols: stocks, rows: stocks.map(s => ({ Symbol: s, LTP: 100 })) };
  return { ok: true, data: stocks.map(s => ({ symbol: s })) };
}
// Every way to fill the table: Fetch on each tab, and on a saved screener with a pasted link.
const WAYS = [...Object.keys(LISTS).map(tab => [tab, false, tab]), ['saved', true, 'saved with a pasted link']];
function fullPage(link, answer = box) {
  const p = makePage(answer, null, LISTS);
  if (link) for (const s of LISTS.saved) p.links['sc_url_' + s.algo.slug] = LINK + s.algo.slug;
  return p;
}

test('used right after loading: name, tab, slug and gid as they always were', async () => {
  for (const [tab, link, way] of WAYS) {
    for (const s of LISTS[tab]) {
      const p = fullPage(link);
      await p.fetch(s.line.value, tab);
      assert.equal(p.title(), s.algo.name, way);
      assert.deepStrictEqual(p.useInAlgo(), s.algo, way);
    }
  }
});

test('the dropdown changed after loading: still the screener in the table', async () => {
  for (const [tab, link, way] of WAYS) {
    const [a, b] = LISTS[tab], p = fullPage(link);
    await p.fetch(a.line.value, tab);
    p.pick(b.line.value, tab);
    assert.equal(p.title(), a.algo.name, way);
    assert.deepStrictEqual(p.useInAlgo(), a.algo, way);
    await p.fetch(b.line.value, tab);
    assert.deepStrictEqual(p.useInAlgo(), b.algo, way + ': the other one, once it is fetched');
  }
});

test('another tab opened after loading: still the screener in the table', async () => {
  for (const [tab, link, way] of WAYS) {
    for (const other of Object.keys(LISTS).filter(t => t !== tab)) {
      for (const usedBefore of [false, true]) {
        const [a] = LISTS[tab], p = fullPage(link), what = way + ', then ' + other + (usedBefore ? ' (used before)' : '');
        if (usedBefore) await p.fetch(LISTS[other][1].line.value, other);
        await p.fetch(a.line.value, tab);
        p.open(other);
        assert.equal(p.title(), a.algo.name, what + ': the table stays on screen');
        assert.deepStrictEqual(p.useInAlgo(), a.algo, what);
      }
    }
  }
});

test('the dropdown or the tab changed while the stocks were loading: the screener that was asked for', async () => {
  for (const [tab, link, way] of WAYS) {
    for (const to of Object.keys(LISTS)) {
      let reply;
      const [a, b] = LISTS[tab], what = way + ', then ' + (to === tab ? 'the dropdown' : to);
      const p = fullPage(link, (route, body) => new Promise(r => { reply = () => r(box(route, body)); }));
      const loading = p.fetch(a.line.value, tab);
      if (to === tab) p.pick(b.line.value, tab); else p.open(to);
      reply();
      await loading;
      assert.equal(p.title(), a.algo.name, what);
      assert.deepStrictEqual(p.useInAlgo(), a.algo, what);
    }
  }
});

test('a load that fails never leaves its name on the stocks loaded before it', async () => {
  for (const [tab, link, way] of WAYS) {
    let ok = true;
    const [a, b] = LISTS[tab], p = fullPage(link, (route, body) => (ok ? box(route, body) : { ok: false, error: 'No' }));
    await p.fetch(a.line.value, tab);
    assert.deepStrictEqual(p.useInAlgo(), a.algo, way);
    ok = false;
    await p.fetch(b.line.value, tab);
    assert.doesNotMatch(p.result(), /Use in algo/, way + ': no button to press');
    assert.deepStrictEqual(p.useInAlgo(), a.algo, way);
  }
});
