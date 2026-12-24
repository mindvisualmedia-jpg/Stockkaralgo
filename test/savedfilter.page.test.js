'use strict';
// test/savedfilter.page.test.js - MY SAVED SCREENERS, ON THE PAGE (2026-12-24).
//
// A refused screener loads nothing, but the page kept the table of the screener loaded
// before it, "Use in algo" button included. That button saves the stocks loaded LAST under
// the screener chosen NOW: one press made an algo with the refused screener's name and
// another screener's stocks. The other tabs always emptied the table first.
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
const REAL = ['escapeHtml', 'fetchSavedFilterStocks', 'clearLoadedScreener', 'renderSavedStocksTable', 'renderScreenerTable', 'screenerMonogram',
  'screenerSymbolKey', 'currentScreenerName', 'getSelectedScreenerUrl', 'getSavedScreenerUrl', 'getSavedUrlKey', 'configureAlgoFromScreener'];

const GOOD = [{ symbol: 'INFY', market_cap: 600000 }, { symbol: 'TCS', market_cap: 1200000 }];
// answer(route, body) is what the box's server says; names = the dropdown, slug -> name.
function makePage(answer, names) {
  const els = {}, alerts = [], links = {};
  const el = (id) => (els[id] = els[id] || { id, innerHTML: '', value: '', disabled: false, style: {} });
  const sel = el('saved-select');
  sel.options = Object.entries(names).map(([value, name]) => ({ value, text: name, dataset: { name } }));
  const ctx = {
    console: { log() {}, error() {} }, String, Number, Array, Object, JSON, Set, Date, Promise,
    window: {}, document: { getElementById: el }, alert: (m) => alerts.push(m),
    localStorage: { getItem: (k) => links[k] || null, setItem: (k, v) => { links[k] = v; } },
    api: async (route, body) => answer(route, body), cfg: () => ({ skToken: 'T' }),
    populateSectorIndustryFilters() {}, updateAlgoSourceInfo() {}, goPage() {},
  };
  vm.createContext(ctx);
  vm.runInContext('var activeTab = "saved", screenerData = [], algoSourceStocks = [], algoSourceMeta = null, currentScreenerSourceMeta = null, _gsheetTabName = "", _gsheetTabGid = null;\n'
    + REAL.map(fnSource).join('\n'), ctx);
  return {
    alerts, links, result: () => el('screener-result').innerHTML, status: () => el('fetch-status').innerHTML, button: el('btn-fetch'),
    fetch(slug) { sel.selectedIndex = sel.options.findIndex(o => o.value === slug); sel.value = slug; return ctx.fetchSavedFilterStocks(); },
    useInAlgo() { ctx.configureAlgoFromScreener(); return ctx.algoSourceMeta && { slug: ctx.algoSourceMeta.slug, stocks: Array.from(ctx.algoSourceStocks, s => s.symbol) }; },
  };
}

const WHY = 'Screener "Old" could not be opened on stockkar.in: Filter not found - it may have been deleted there. Stocks NOT loaded, so a wrong universe is never traded.';
const NAMES = { good: 'Good', bad: 'Old' };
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
    assert.deepEqual(p.useInAlgo(), { slug: 'good', stocks: ['INFY', 'TCS'] }, 'a screener that loads is used as before');
    await p.fetch('bad');
    assert.match(p.status(), says, what);
    assert.equal(p.result(), '', what + ': the other screener\'s table is gone, button and all');
    assert.deepEqual(p.useInAlgo(), { slug: 'good', stocks: ['INFY', 'TCS'] }, what + ': never the new name on the old stocks');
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
  assert.deepEqual(p.useInAlgo(), { slug: 'bad', stocks: ['DLF'] });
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
