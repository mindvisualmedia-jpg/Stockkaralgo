'use strict';
// test/savedfilter.endpoint.test.js - A SAVED STOCKLAB SCREENER, FROM
// STOCKKAR.IN TO THE BASKET (2026-12-24).
//
// stockkar.in launched 45 new filters (company figures, technicals, volume,
// the screener list) and changed several old ones. The translation itself is
// held to the site's own code by savedfilter.oracle.test.js; this file runs
// the REAL server against a fake stockkar.in and pins what happens around it:
//  - tonight's levels and the company-size edges are asked for only by a
//    screener that uses them, with the algo's own token, and once an hour;
//  - a new setting this version does not know is refused by name, never dropped;
//  - when stockkar.in says no, its reason reaches the screen and the daily
//    alert - it is not "no stocks found";
//  - A SCREENER THAT CANNOT BE READ (deleted, signed out, no longer Pro) NEVER
//    BECOMES A BASKET. Its missing config used to pass as "no filters", which
//    is nearly the whole market, and the morning refresh would have put that
//    into a running algo;
//  - a filter saved on the Rotation page is not a Stocklab screener.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');

const FX = path.join(__dirname, 'fixtures', 'savedfilters');
const META = JSON.parse(fs.readFileSync(path.join(FX, '_site-meta.json'), 'utf8'));
const LIVE = JSON.parse(fs.readFileSync(path.join(FX, '_site-defaults.json'), 'utf8'));

// Every broker host is a closed local port: nothing here reaches a broker.
const CLOSED_BROKERS = {};
for (const k of ['DHAN', 'KITE', 'FYERS', 'ANGEL']) {
  Object.assign(CLOSED_BROKERS, { ['STOCKKAR_' + k + '_API_HOST']: '127.0.0.1', ['STOCKKAR_' + k + '_API_PROTO']: 'http', ['STOCKKAR_' + k + '_API_PORT']: '9' });
}
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-savedfilter-'));
fs.writeFileSync(path.join(dataDir, 'order_log.json'), '[]');
fs.writeFileSync(path.join(dataDir, 'telegram.json'), JSON.stringify({ enabled: true, botToken: 'BOT', chatId: '1', alerts: {}, lastAlert: {} }));
Object.assign(process.env, { STOCKKAR_LICENCE_ENFORCE: '0', STOCKKAR_DATA_DIR: dataDir, STOCKKAR_TEST_INTERNALS: '1', ...CLOSED_BROKERS });

// ---- a stockkar.in that answers the way the real API does -------------------
const WHOLE_MARKET = Array.from({ length: 900 }, (_, i) => ({ symbol: 'ANY' + i, fincode: 1000 + i, market_cap: 90000 - i }));
const PICKED = [{ symbol: 'INFY', fincode: 1, market_cap: 600000 }, { symbol: 'TCS', fincode: 2, market_cap: 1200000 }];
let screens, refuse, calls, listed;
const fakeSite = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const q = u.searchParams;
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const auth = String(req.headers.authorization || '').replace(/^Bearer /, '');
  calls.push({ path: u.pathname, q, auth });
  const said = Object.keys(refuse).find(k => u.pathname.includes(k));
  if (said) return send(refuse[said][0], { detail: refuse[said][1] });
  const own = (u.pathname.match(/^\/api\/saved-filter\/slug\/([^/]+)\/stocks$/) || [])[1];
  if (own && listed[own]) return send(200, { count: listed[own].length, data: listed[own] });      // not offered yet: a 404 today
  const slug = (u.pathname.match(/^\/api\/saved-filter\/slug\/([^/]+)$/) || [])[1];
  if (slug) {
    if (auth === 'EXPIRED') return send(401, { detail: 'Not authenticated' });
    if (auth === 'FREE') return send(403, { detail: 'Only pro users can access shared filters' });
    return screens[slug] ? send(200, screens[slug]) : send(404, { detail: 'Filter not found' });
  }
  if (u.pathname === '/api/global-filter/filters/ranges') return send(200, LIVE.ranges);
  if (u.pathname === '/api/global-filter/available-quarters') return send(200, META.quarters);
  if (u.pathname === '/api/global-filter/fundamentals/meta') return send(200, META.fundamentals);
  if (u.pathname === '/api/global-filter/technical/meta') return send(200, META.technical);
  if (u.pathname === '/api/global-filter/valid-trading-dates') return send(200, { dates: ['2026-12-21', '2026-12-22', '2026-12-23'] });
  if (u.pathname === '/api/global-filter/stocks') {
    if (q.get('sort_by') === 'market_cap' && q.get('limit') === '2') {          // the two rank reads of the company-size edges
      const c = META.capCuts;
      return send(200, { count: 900, data: q.get('offset') === '99' ? [{ market_cap: c.r100 }, { market_cap: c.r101 }] : [{ market_cap: c.r250 }, { market_cap: c.r251 }] });
    }
    // Any condition beyond the page's starting set narrows; that set alone is nearly the whole market.
    const narrow = [...q.keys()].some(k => !/^(limit|offset|sort_by|sort_order|market_cap_|close_price_)/.test(k));
    const rows = narrow ? PICKED : WHOLE_MARKET;
    return send(200, { count: rows.length, data: rows.slice(0, Number(q.get('limit') || 20)) });
  }
  send(404, { detail: 'Not Found' });
});
const told = [];                 // Telegram messages, as the customer would read them
const fakeTg = http.createServer((req, res) => {
  let d = ''; req.on('data', c => (d += c));
  req.on('end', () => { told.push(JSON.parse(d).text); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
});
const realRequest = https.request;
let sitePort = 0, tgPort = 0;
https.request = function (opts, cb) {
  if (opts && typeof opts === 'object' && opts.hostname === 'api.telegram.org') {
    return http.request({ host: '127.0.0.1', port: tgPort, path: opts.path, method: opts.method, headers: opts.headers }, cb);
  }
  if (opts && typeof opts === 'object' && /(^|\.)stockkar\.in$/.test(String(opts.hostname))) {
    return http.request({ host: '127.0.0.1', port: sitePort, path: opts.path, method: opts.method, headers: opts.headers }, cb);
  }
  return realRequest.apply(this, arguments);
};

// The server under test listens before server.js loads: its own in-process calls (the
// morning refresh) go to PORT.
let S;
const app = http.createServer((req, res) => S.handleRequest(req, res));
let appPort;
function post(pathname, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request({ hostname: '127.0.0.1', port: appPort, path: pathname, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'x-stockkar-internal': S.INTERNAL_SECRET } }, (res) => {
      let d = ''; res.on('data', c => (d += c));
      res.on('end', () => resolve(JSON.parse(d)));
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('no answer to ' + pathname + ' in 10 s')));
    req.end(payload);
  });
}
const load = (slug, token) => post('/saved-filter-stocks', { token: token || 'PRO', filterId: slug, filterName: slug });
const screen = (name, activeFilters, rest, type) => ({ id: 7, name, type: type || 'Custom Filter', filters: { activeFilters, ...rest } });
const stocksCalls = () => calls.filter(c => c.path === '/api/global-filter/stocks' && c.q.get('limit') !== '2');
const asked = (p) => calls.filter(c => c.path === p).length;

const listen = (srv) => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
before(async () => {
  [sitePort, tgPort, appPort] = await Promise.all([listen(fakeSite), listen(fakeTg), listen(app)]);
  process.env.PORT = String(appPort);
  S = require('../server.js')._internals;
});
after(() => {
  https.request = realRequest;
  return Promise.all([app, fakeSite, fakeTg].map(srv => { srv.closeAllConnections(); return new Promise(r => srv.close(r)); }));
});
beforeEach(() => {
  screens = {}; refuse = {}; calls = []; listed = {}; told.length = 0;
  S.resetStocklabCache();
});

test('a screener that cannot be read never becomes a basket: deleted, signed out, no longer Pro', async () => {
  screens.mine = screen('Mine', ['Sector'], { selectedIndustries: ['IT - Software'] });
  for (const [slug, token, why] of [['gone', 'PRO', /Filter not found/], ['mine', 'EXPIRED', /Not authenticated/], ['mine', 'FREE', /Only pro users/]]) {
    calls = [];
    const r = await load(slug, token);
    assert.equal(r.ok, false, slug + ' as ' + token + ' loaded ' + (r.data || []).length + ' stocks');
    assert.match(r.error, why);
    assert.equal(stocksCalls().length, 0, 'no stocks were asked for');
  }
  const ok = await load('mine');
  assert.deepEqual([ok.ok, ok.data.length], [true, 2]);
});

test('the morning refresh keeps a running algo on its own stocks, and the alert says why', async () => {
  const SCHEDULE = path.join(dataDir, 'algo_schedule.json');
  const basket = [{ symbol: 'OLD1' }, { symbol: 'OLD2' }];
  const job = (id, config) => ({ id, enabled: true, config: { algoTab: 'saved', stockkarToken: 'PRO', algoName: id, screenerName: 'S', screenerStocks: basket, screenerStockCount: 2, ...config } });
  const jobs = [
    job('algo-deleted', { screenerSlug: 'gone' }),
    job('algo-not-pro', { screenerSlug: 'mine', stockkarToken: 'FREE' }),
    job('algo-fine', { screenerSlug: 'mine' }),
    job('algo-hit-before', { screenerSlug: 'gone', screenerStocks: Array.from({ length: 2000 }, (_, i) => ({ symbol: 'X' + i })), screenerStockCount: 2000 }),
  ];
  fs.writeFileSync(SCHEDULE, JSON.stringify({ jobs }));
  screens.mine = screen('Mine', ['ROA'], { fundFilters: { ROA: { a: 2, b: 2 } } });
  const said = {};
  for (const j of jobs) said[j.id] = await new Promise(r => S.refreshAlgoScreener(j, (err, count) => { if (err) S.notifyScreenerRefreshFailure(j, err); r(err || count); }));
  assert.match(said['algo-deleted'], /Filter not found - it may have been deleted there/);
  assert.match(said['algo-not-pro'], /Only pro users can access shared filters/);
  assert.equal(said['algo-fine'], 2);
  const kept = Object.fromEntries(JSON.parse(fs.readFileSync(SCHEDULE, 'utf8')).jobs.map(j => [j.id, j]));
  assert.deepEqual(kept['algo-deleted'].config.screenerStocks, basket, 'the basket it had, never the whole market');
  assert.deepEqual(kept['algo-not-pro'].config.screenerStocks, basket);
  assert.equal(kept['algo-deleted'].screenerRefreshedDate, undefined, 'not stamped as refreshed: it is tried again');
  assert.deepEqual(kept['algo-fine'].config.screenerStocks.map(r => r.symbol), ['INFY', 'TCS']);
  for (const t0 = Date.now(); told.length < 3 && Date.now() - t0 < 5000;) await new Promise(r => setTimeout(r, 10));
  assert.equal(told.length, 3);
  const alert = (id) => told.find(t => t.includes(id));
  assert.match(alert('algo-deleted'), /Filter not found - it may have been deleted there/);
  assert.match(alert('algo-deleted'), /still scanning yesterday's 2 stocks/);
  assert.doesNotMatch(alert('algo-deleted'), /the market list/);
  assert.match(alert('algo-hit-before'), /2000 stocks is the market list, not your screener/, 'an algo the old version already filled is named');
  told.forEach(t => assert.doesNotMatch(t.replace(/<\/?b>/g, ''), /[<>]/, 'nothing Telegram would refuse to show'));
});

test('the new cards ask for tonight\'s levels with the algo\'s own token, once an hour', async () => {
  screens.night = screen('Night', ['Operating Margin', 'Traded value', 'Market Cap', 'Price vs Delivery', 'Screener list'], {
    fundFilters: { 'Operating Margin': { a: 2, b: 2 } }, techFilters: { 'Traded value': { at: 'tv', picks: { tv: { v: 0.2 } } } },
    marketCapSize: ['mid'], marketCapRange: [1, 2], volFilters: { 'Price vs Delivery': { price: 'up', dlv: 'up', way: '' } }, screenerList: 'ema-uptrend-stack' });
  for (let k = 0; k < 2; k++) {
    calls = [];
    const r = await load('night');
    assert.deepEqual([r.ok, r.error, r.data && r.data.length], [true, undefined, 2]);
    const q = stocksCalls()[0].q;
    assert.equal(q.get('fund'), 'opm:ttm:level:22::', 'the level stockkar.in serves tonight (22), not the built-in one');
    assert.equal(q.get('tech'), 'tv:now:ge0.5:', 'my own number, held to the least stockkar.in takes tonight');
    assert.equal(q.get('vol'), 'pd:up:up:');
    assert.equal(q.get('screener'), 'ema-uptrend-stack');
    assert.deepEqual([q.get('market_cap_min'), q.get('market_cap_max')], ['31234.56', '87654.33'], 'mid cap on today\'s edges, not on the saved range');
    assert.equal(q.get('preview'), null);
    calls.forEach(c => assert.equal(c.auth, 'PRO'));
    // Everything one load asks stockkar.in for: one address it may offer one day, no other guesses.
    const paths = calls.map(c => c.path.replace('/api/global-filter/', '')).sort();
    const always = ['/api/saved-filter/slug/night', '/api/saved-filter/slug/night/stocks'];
    assert.deepEqual(paths, k ? [...always, 'stocks'] : [...always, 'available-quarters', 'filters/ranges', 'fundamentals/meta', 'stocks', 'stocks', 'stocks', 'technical/meta']);
  }
  calls = [];
  await load('night', 'OTHER');
  assert.equal(asked('/api/global-filter/fundamentals/meta'), 1, 'another login reads its own answer');
});

test('the day stockkar.in lists a saved screener itself, its list is used - even for a card this version does not know', async () => {
  screens.x = screen('X', ['Market Cap', 'Price Action'], {});
  assert.equal((await load('x')).ok, false, 'not offered: refused by name');
  listed.x = [{ symbol: 'INFY', fincode: 1 }, { symbol: 'DLF', fincode: 3 }];
  const r = await load('x');
  assert.deepEqual([r.ok, r.data.map(s => s.symbol)], [true, ['INFY', 'DLF']]);
  assert.equal(stocksCalls().length, 0, 'nothing is translated');
  // and it never opens a screener that could not be read, or one of another page
  listed.gone = WHOLE_MARKET; listed.rot = WHOLE_MARKET;
  screens.rot = { id: 1, name: 'R', type: 'Rotation Filter', filters: { rules: [] } };
  assert.equal((await load('gone')).ok, false);
  assert.equal((await load('rot')).ok, false);
});

test('a screener that needs none of it asks for none of it', async () => {
  screens.plain = screen('Plain', ['Market Cap', 'Volume Traces', 'ROE'], { marketCapRange: [500, 9000.505], volumeDays: 30, volumeMultiplier: 3, roeRange: [15.5, 60] });
  const r = await load('plain');
  assert.equal(r.ok, true);
  assert.equal(asked('/api/global-filter/fundamentals/meta') + asked('/api/global-filter/technical/meta'), 0);
  const q = stocksCalls()[0].q;
  assert.deepEqual([q.get('market_cap_min'), q.get('market_cap_max'), q.get('roe_min')], ['500', '9000.51', '15.5']);
});

test('without tonight\'s answers: a company size keeps its saved range, a market level is refused, an own number still works', async () => {
  screens.size = screen('Size', ['Market Cap', 'ROE'], { marketCapSize: ['small'], marketCapRange: [0, 31000], roeRange: [10, 50] });
  screens.level = screen('Level', ['P/E vs Its Own Usual', 'EPS'], { fundFilters: { EPS: { a: 2, b: 2 } } });
  screens.own = screen('Own', ['EPS'], { fundFilters: { EPS: { v: 20 } } });
  refuse = { 'fundamentals/meta': [503, 'Fundamental filters are prepared nightly; they will be available after tonight\'s data update.'] };
  const level = await load('level');
  assert.equal(level.ok, false);
  assert.match(level.error, /"EPS" uses the market's own levels, and stockkar\.in did not send tonight's/);
  assert.equal(stocksCalls().length, 0);
  assert.equal((await load('own')).ok, true);
  assert.equal(stocksCalls()[0].q.get('fund'), 'eps:ttm:level:20::');
  refuse = {}; calls = [];
  assert.equal((await load('level')).ok, true, 'a failed answer is not remembered');
  const cuts = META.capCuts;
  try {
    META.capCuts = { r100: null, r101: 5, r250: 4, r251: 3 }; calls = [];
    assert.equal((await load('size')).ok, true);
    assert.deepEqual([stocksCalls()[0].q.get('market_cap_min'), stocksCalls()[0].q.get('market_cap_max')], ['0', '31000']);
  } finally { META.capCuts = cuts; }
});

test('a setting this version does not know is refused by name, never dropped', async () => {
  const cases = {
    'a new way of a figure': [['ROE'], { roeRange: [15, 60], fundFilters: { ROE: { way: 'e10' } } }, /"ROE" is saved with a setting Stockkar Algo does not know yet \(way "e10"\)/],
    'a new series': [['Price change'], { techFilters: { 'Price change': { at: 'chg_3y', picks: { chg_3y: { a: 2, b: 2 } } } } }, /"Price change".*series "chg_3y"/],
    'a new part of a volume card': [['Volume Traces'], { volFilters: { 'Volume Traces': { step: 'third', size: 3 } } }, /"Volume Traces".*part "third"/],
    'a card it has never seen': [['Market Cap', 'Price Action'], {}, /"Price Action" which Stockkar Algo cannot map yet/],
    'markup in a setting': [['Price change'], { techFilters: { 'Price change': { picks: { '<b>': { a: 2, b: 2 } } } } }, /series "b"/],
    'markup in the name of a card': [['P/E < 20'], {}, /"P\/E  20" which Stockkar Algo cannot map yet/],
  };
  for (const [what, [active, rest, why]] of Object.entries(cases)) {
    screens.x = screen('X', active, rest); calls = [];
    const r = await load('x');
    assert.equal(r.ok, false, what);
    assert.match(r.error, why, what);
    assert.match(r.error, /Stocks NOT loaded, so a wrong universe is never traded/);
    assert.doesNotMatch(r.error, /[<>]/, what);
    assert.equal(stocksCalls().length, 0, what);
  }
});

test('when stockkar.in refuses the stocks, its own reason is shown, not "no stocks"', async () => {
  screens.pro = screen('A <b>name</b>', ['EPS'], { fundFilters: { EPS: { v: 20 } } });
  const real = [[403, 'Fundamental filters are a Pro feature.', /was refused by stockkar\.in: Fundamental filters are a Pro feature\. Stocks NOT loaded/],
    [503, 'Fundamental filters are prepared nightly.', /prepared nightly\. Stocks NOT/], [400, 'Unknown screener.', /Unknown screener\./],
    [400, "tech: level must be 0, 1, 2, 01, 12 or ge<number> / le<number>, got '3'", /genumber \/ lenumber, got '3'/],
    [422, [{ loc: ['query', 'limit'], msg: 'Input should be a valid integer' }], /Input should be a valid integer/], [502, undefined, /HTTP 502/]];
  for (const [status, detail, why] of real) {
    refuse = { 'global-filter/stocks': [status, detail] };
    const r = await load('pro');
    assert.equal(r.ok, false, String(status));
    assert.match(r.error, why);
    assert.doesNotMatch(r.error, /[<>]/);
  }
});

test('a filter saved on the Rotation page, or an empty item, is not a Stocklab screener', async () => {
  const rotation = { asset_type: 'stock', benchmark_fincode: 1, start_date: { rolling: true, back: 0 }, rules: [{ timeframe: 'weekly', direction: 'up' }] };
  screens.rot = { id: 1, name: 'My rotation', type: 'Rotation Filter', filters: rotation };
  screens.demand = { id: 2, name: 'Old demand', type: 'Demand Filter', filters: { minScore: 80 } };
  screens.kind = { id: 3, name: 'New kind', type: 'Something Else', filters: { rules: [] } };
  screens.none = { id: 4, name: 'Nothing', type: 'Custom Filter' };
  for (const [slug, why] of [['rot', /saved on the Rotation page of stockkar\.in, not on Stocklab/], ['demand', /Demand Checker/], ['kind', /has no Stocklab filters in it/], ['none', /came back without its filters/]]) {
    const r = await load(slug);
    assert.equal(r.ok, false, slug);
    assert.match(r.error, why);
  }
  assert.equal(stocksCalls().length, 0);
  // A very old screener has no list of cards but does have settings: the page opens it, so it loads.
  screens.old = screen('Old', undefined, { selectedBaskets: ['Nifty 50'] });
  assert.equal((await load('old')).ok, true);
  assert.equal(stocksCalls()[0].q.get('baskets'), 'Nifty 50');
});

test('Quarterly EPS Growth without a saved quarter uses the newest one, and is refused when there is none', async () => {
  screens.eps = screen('Eps', ['Quarterly EPS Growth'], {});
  refuse = { 'available-quarters': [502, undefined] };
  const r = await load('eps');
  assert.equal(r.ok, false);
  assert.match(r.error, /"Quarterly EPS Growth" uses the newest results quarter, and stockkar\.in did not send it/);
  refuse = {}; calls = [];
  assert.equal((await load('eps')).ok, true, 'half an answer is not kept for an hour');
  assert.equal(stocksCalls()[0].q.get('quarter'), '202609 vs 202509', 'stockkar.in lists the newest first');
  screens.eps = screen('Eps', ['Quarterly EPS Growth'], { quarterlyEpsQuarter: '202603 vs 202503', quarterlyEpsRange: [25, 400] });
  calls = [];
  assert.equal((await load('eps')).ok, true);
  const q = stocksCalls()[0].q;
  assert.deepEqual([q.get('quarter'), q.get('eps_growth_min'), q.get('eps_growth_max')], ['202603 vs 202503', '25', '400']);
});
