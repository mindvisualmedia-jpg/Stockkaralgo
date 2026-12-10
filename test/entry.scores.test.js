'use strict';
// test/entry.scores.test.js - THE SCORE AT ENTRY, AND THE DAY IT IS FROM
// (2026-12-10).
//
// Owner: "Demand checker does not match criteria". KAJARIACER was bought on
// 9 Dec at 9:25 by an algo with a Big Player band; the Demand Checker showed
// Big Player 40 for 09 Dec. stockkar.in's own history (read 10 Dec): 85 from
// 30 Nov to 7 Dec, 75 on 8 Dec, 40 on 9 Dec. A day is scored from its CLOSE
// and written at night, so at 9:25 the newest score anywhere was 8 Dec's 75,
// not 40. The row named only its band - not the score it read, nor the day
// that score is from - so nobody could check it.
//
// Now every entry row carries each score reading and its day:
// "... · Big Player Score 75 as of 08 Dec 2026 · RSI 55 at entry".
// The real scheduler runs here on the server's UTC clock.
process.env.TZ = 'UTC';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { createFakeDhan } = require('./fake-dhan');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-entryscores-'));
const SCHEDULE = path.join(dataDir, 'algo_schedule.json');
const stamp = new Date().toISOString();
fs.writeFileSync(path.join(dataDir, 'dhan_token.json'), JSON.stringify({ clientId: 'FAKECLIENT', token: 'fake-token', savedAt: stamp, updatedAt: stamp }));
fs.writeFileSync(path.join(dataDir, 'active_broker.json'), JSON.stringify({ broker: 'dhan', setAt: stamp }));
const CLOSED = {};
for (const k of ['KITE', 'FYERS', 'ANGEL']) Object.assign(CLOSED, { ['STOCKKAR_' + k + '_API_HOST']: '127.0.0.1', ['STOCKKAR_' + k + '_API_PROTO']: 'http', ['STOCKKAR_' + k + '_API_PORT']: '9' });
Object.assign(process.env, {
  STOCKKAR_LICENCE_ENFORCE: '0', STOCKKAR_DATA_DIR: dataDir, STOCKKAR_TEST_INTERNALS: '1', STOCKKAR_TELEGRAM_DISABLED: '1',
  STOCKKAR_DHAN_API_HOST: '127.0.0.1', STOCKKAR_DHAN_API_PROTO: 'http', ...CLOSED,
});

// TradingView answers at once: every stock at 100, just above its EMAs, RSI 55.
let tvAsked = 0, tvPort = 0;
const tvRow = (t) => ({ s: t, d: [t, 100, 99, 101, 98, 1e6, 99.5, 99.5, 99.5, 99.5, 99.5, 99.5, 99.5, 99.5, 55, 1, 1, 1e6, 105, 90, 25, 95, 95, 95, 95, 95, 95, 95, 95] });
const fakeTv = http.createServer((req, res) => {
  let d = '';
  req.on('data', c => (d += c));
  req.on('end', () => {
    let tickers = [];
    try { tickers = JSON.parse(d).symbols.tickers; } catch { /* answered empty */ }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ totalCount: tickers.length, data: tickers.map(tvRow) }));
  });
});
const realRequest = https.request;
https.request = function (opts, cb) {
  if (opts && typeof opts === 'object' && opts.hostname === 'scanner.tradingview.com') {
    tvAsked++;
    return http.request({ host: '127.0.0.1', port: tvPort, path: opts.path, method: opts.method, headers: opts.headers }, cb);
  }
  return realRequest.apply(this, arguments);
};

const SECURITIES = { 1594: 'INFY', 3787: 'WIPRO', 4717: 'GAIL' };
const fake = createFakeDhan({ securities: SECURITIES, marketPrice: 100 });

let S;
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 20000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await wait(20); }
}
const job = () => JSON.parse(fs.readFileSync(SCHEDULE, 'utf8')).jobs[0];
const buysFor = (sym) => fake.sent('POST', '/v2/orders').filter(r => String(r.body && r.body.transactionType).toUpperCase() === 'BUY'
  && SECURITIES[r.body.securityId] === sym);
function istWallNow() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

const BAND = { indicator: 'big_player_score', type: 'score', minScore: 65, maxScore: 100 };
// The three row shapes a basket can hold. A saved screener with a demand
// window ships _START/_END and their dates (the 8 -> 9 Dec rows are
// KAJARIACER's real numbers); latest mode ships the plain column and
// demand_latest_date; a built-in screener row has the score and no date.
const WINDOW_8DEC = { big_player_score_start: 85, big_player_score_end: 75, demand_start_date: '2026-12-01', demand_end_date: '2026-12-08' };
const WINDOW_9DEC = { big_player_score_start: 75, big_player_score_end: 40, demand_start_date: '2026-12-08', demand_end_date: '2026-12-09' };
const LATEST_8DEC = { big_player_score: 70, demand_latest_date: '2026-12-08' };
const NO_DATE = { big_player_score: 90 };

before(async () => {
  await new Promise(r => fakeTv.listen(0, '127.0.0.1', () => { tvPort = fakeTv.address().port; r(); }));
  fakeTv.unref();
  await new Promise(r => fake.listen(port => { process.env.STOCKKAR_DHAN_API_PORT = String(port); r(); }));
  S = require('../server.js')._internals;
  S.seedDhanSecurityMap(Object.fromEntries(Object.entries(SECURITIES).flatMap(([id, sym]) => [[sym, id], ['NSE:' + sym, id]])));
});
after(() => {
  https.request = realRequest;
  return new Promise(r => fakeTv.close(() => fake.close(() => r())));
});
beforeEach(() => { S.writeOrderLog([]); tvAsked = 0; });

const tv = (sym) => ({ symbol: 'NSE:' + sym, ltp: 100, ema: { 50: 99.5 }, emaW: { 50: 99 }, rsi: 55 });
const candidate = (row, filters) => S.buildAlgoCandidates([tv('KAJARIACER')], { screenerStocks: [{ symbol: 'KAJARIACER', ...row }], entryFilters: filters || [BAND], capital: 10000 })[0];
const score = (c) => c.criteria.find(x => x.type === 'score');

test('a demand window row: the score is the _END column and its day is demand_end_date', () => {
  const c = candidate(WINDOW_8DEC);
  assert.equal(score(c).value, 75);
  assert.equal(score(c).asOf, '2026-12-08');
  assert.equal(c.withinEMA, true, '75 is inside 65-100');
  assert.equal(S.entryCriteriaWithReadings('Big Player Score 65-100', c),
    'Big Player Score 65-100 · Big Player Score 75 as of 08 Dec 2026 · RSI 55 at entry');
});

test('the 9 Dec score (40) fails the same band - the stock the Demand Checker showed would not have been bought', () => {
  const c = candidate(WINDOW_9DEC);
  assert.equal(score(c).value, 40);
  assert.equal(score(c).pass, false);
  assert.equal(c.withinEMA, false);
});

test('latest mode: the plain column and demand_latest_date; with both shapes the date follows the column the value came from', () => {
  const latest = candidate(LATEST_8DEC);
  assert.deepEqual([score(latest).value, score(latest).asOf], [70, '2026-12-08']);
  const both = candidate({ ...WINDOW_8DEC, big_player_score: 90, demand_latest_date: '2026-12-09' });
  assert.deepEqual([score(both).value, score(both).asOf], [75, '2026-12-08'], 'END value, END date');
  const stamped = candidate({ big_player_score_end: 75, demand_end_date: '2026-12-08T00:00:00' });
  assert.equal(score(stamped).asOf, '2026-12-08', 'a timestamp is cut to its day');
});

test('no date on the row: the reading still shows, "at entry", and no date is made up', () => {
  const c = candidate(NO_DATE);
  assert.equal(score(c).asOf, '');
  assert.equal(S.entryCriteriaWithReadings('Big Player Score 65-100', c),
    'Big Player Score 65-100 · Big Player Score 90 at entry · RSI 55 at entry');
  const odd = candidate({ big_player_score: 90, demand_latest_date: 'yesterday' });
  assert.equal(score(odd).asOf, '', 'an unreadable date is dropped, not guessed');
});

test('two score rules: each reading in the order of the rules', () => {
  const row = { big_player_score_end: 75, growth_score_end: 84, demand_end_date: '2026-12-08' };
  const c = candidate(row, [{ indicator: 'growth_score', type: 'score', minScore: 70, maxScore: 100 }, BAND]);
  assert.equal(S.entryCriteriaWithReadings('base', c),
    'base · Growth Score 84 as of 08 Dec 2026 · Big Player Score 75 as of 08 Dec 2026 · RSI 55 at entry');
});

test('an algo without a score rule reads exactly as before', () => {
  const c = candidate({}, [{ indicator: 'ema50', withinPct: 3 }]);
  assert.equal(S.entryCriteriaWithReadings('EMA50 within 3%', c), 'EMA50 within 3% · RSI 55 at entry');
  assert.equal(S.entryCriteriaWithReadings('EMA50 within 3%', { criteria: [] }), 'EMA50 within 3%', 'no reading at all: the rule alone');
});

test('stockkarScoreDate reads only the three demand scores', () => {
  assert.equal(S.stockkarScoreDate('momentum_score', { momentum_score_end: 50, demand_end_date: '2026-12-08' }), '2026-12-08');
  assert.equal(S.stockkarScoreDate('returns_efficiency', { returns_efficiency: 80, demand_latest_date: '2026-12-08' }), '');
  assert.equal(S.stockkarScoreDate('constructor', { demand_latest_date: '2026-12-08' }), '');
  assert.equal(S.stockkarScoreDate('big_player_score', undefined), '');
});

test('the real scheduler, on the server\'s UTC clock: the row records the score it bought on and its day', { timeout: 60000 }, async () => {
  assert.equal(new Date().getTimezoneOffset(), 0, 'this file runs on the server\'s UTC clock');
  fs.writeFileSync(SCHEDULE, JSON.stringify({ jobs: [{ id: 'job-scores', enabled: true, status: 'active', createdAt: stamp, updatedAt: stamp,
    config: { broker: 'dhan', dhanClient: 'FAKECLIENT', dhanToken: 'fake-token', stockkarToken: 'SKTOKEN', screenerSlug: 'scores-test',
      algoName: 'Scores test', slMethod: 'pct', slPct: 3, t1Pct: 5, t1Qty: 50, t2Pct: 10,
      screenerStocks: [{ symbol: 'INFY', ...WINDOW_8DEC }, { symbol: 'WIPRO', ...WINDOW_9DEC }, { symbol: 'GAIL', ...NO_DATE }],
      capital: 10000, maxOpenPositions: 3, entryFilters: [BAND], runTime: '00:00', endTime: '23:59', days: 'all', checkIntervalMinutes: 3,
      segment: 'CNC', exchange: 'NSE', entryOrderType: 'limit', exitOrderType: 'limit', testMode: false } }] }));
  S.checkBackendSchedule({ now: istWallNow() });
  await until(() => job().lastResult && job().lastResult.status !== 'running' && tvAsked === 1, 'the check to finish');

  assert.equal(buysFor('INFY').length, 1, 'INFY bought on its 8 Dec score');
  assert.equal(buysFor('GAIL').length, 1, 'GAIL bought on its undated score');
  assert.equal(buysFor('WIPRO').length, 0, 'WIPRO (40) not bought');
  const bySym = Object.fromEntries(S.readOrderLog().map(r => [r.symbol, r]));
  assert.equal(bySym.INFY.entryCriteria, 'Big Player Score 65-100 · Big Player Score 75 as of 08 Dec 2026 · RSI 55 at entry');
  assert.equal(bySym.GAIL.entryCriteria, 'Big Player Score 65-100 · Big Player Score 90 at entry · RSI 55 at entry');
  assert.equal(bySym.INFY.entryRsi, 55, 'the RSI field is unchanged');
  assert.ok(!bySym.WIPRO, 'no row for WIPRO');
});
