'use strict';
// test/scheduler.overlap.test.js - ONE CHECK AT A TIME, ON THE SERVER'S UTC
// CLOCK (2026-12-04).
//
// Every real Stockkar server runs on UTC. checkBackendSchedule stamped its
// 'running' lock with getIstNow().toISOString(): the IST wall clock written as
// if it were UTC, 5.5 h in the future. scheduler-locks.js counts a future
// stamp as stale, so on a real server the lock never held. A check still
// waiting on TradingView (40 s timeout) or the broker (30 s) at the next
// 30-second tick got a twin. The twin chose the same stocks, Dhan's open-order
// guard refused every one ("Safety block"), and 3 refusals in one check halted
// the algo for the rest of the day: "Paused after an account error - resumes
// next day or when you click Run now". Tests on an IST machine never saw it -
// there the stamp is right - so this file runs on UTC.
process.env.TZ = 'UTC';   // the server's clock; set before anything reads a Date

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { createFakeDhan } = require('./fake-dhan');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-overlap-'));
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

// TradingView: each scan waits until the test lets it answer. Every stock it
// is asked about sits just above its EMA 20, so all of them qualify.
const tvHeld = [];
let tvAsked = 0, tvPort = 0;
const tvRow = (t) => ({ s: t, d: [t, 100, 99, 101, 98, 1e6, 99.5, 99.5, 99.5, 99.5, 99.5, 99.5, 99.5, 99.5, 55, 1, 1, 1e6, 105, 90, 25, 95, 95, 95, 95, 95, 95, 95, 95] });
const fakeTv = http.createServer((req, res) => {
  let d = '';
  req.on('data', c => (d += c));
  req.on('end', () => {
    let tickers = [];
    try { tickers = JSON.parse(d).symbols.tickers; } catch { /* answered empty */ }
    tvHeld.push(() => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ totalCount: tickers.length, data: tickers.map(tvRow) })); });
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

const SECURITIES = { 1594: 'INFY', 3787: 'WIPRO', 4717: 'GAIL', 11536: 'TCS', 1333: 'HDFCBANK', 1660: 'ITC', 2885: 'RELIANCE' };
const fake = createFakeDhan({ securities: SECURITIES, marketPrice: 100 });

let S, app, appPort;
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 20000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await wait(20); }
}
const job = () => JSON.parse(fs.readFileSync(SCHEDULE, 'utf8')).jobs[0];
const buysFor = (syms) => fake.sent('POST', '/v2/orders').filter(r => String(r.body && r.body.transactionType).toUpperCase() === 'BUY'
  && syms.includes(SECURITIES[r.body.securityId]));
const rowsFor = (syms) => S.readOrderLog().filter(r => syms.includes(r.symbol));
// What getIstNow() hands the scheduler: the IST wall clock in a Date's local
// fields. Moved to a weekday, because the scheduler sleeps at weekends.
function istWallNow() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}
const tick = () => S.checkBackendSchedule({ now: istWallNow() });   // what the 30-second timer runs
function writeJob(syms, patch) {
  fs.writeFileSync(SCHEDULE, JSON.stringify({ jobs: [{ id: 'job-overlap', enabled: true, status: 'active', createdAt: stamp, updatedAt: stamp,
    config: { broker: 'dhan', dhanClient: 'FAKECLIENT', dhanToken: 'fake-token', stockkarToken: 'SKTOKEN', screenerSlug: 'overlap-test',
      algoName: 'Overlap test', screenerStocks: syms.map(s => ({ symbol: s })), slMethod: 'pct', slPct: 3, t1Pct: 5, t1Qty: 50, t2Pct: 10,
      capital: 10000, maxOpenPositions: syms.length, entryFilters: [], runTime: '00:00', endTime: '23:59', days: 'all', checkIntervalMinutes: 3,
      segment: 'CNC', exchange: 'NSE', entryOrderType: 'limit', exitOrderType: 'limit', testMode: false },
    ...patch }] }));
}
function runNow() {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ id: 'job-overlap' });
    const req = http.request({ host: '127.0.0.1', port: appPort, path: '/algo-schedule/run-now', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), 'x-stockkar-internal': S.INTERNAL_SECRET } }, (res) => {
      let d = ''; res.on('data', c => (d += c)); res.on('end', () => { try { resolve(JSON.parse(d)); } catch (e) { reject(new Error(d)); } });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => req.destroy(new Error('no answer from run-now in 10 s')));
    req.end(payload);
  });
}
// Let every scan still waiting answer, then wait for the algo to settle.
async function finishChecks() {
  await until(() => { while (tvHeld.length) tvHeld.shift()(); return job().lastResult && job().lastResult.status !== 'running'; }, 'the check to finish');
}

before(async () => {
  await new Promise(r => fakeTv.listen(0, '127.0.0.1', () => { tvPort = fakeTv.address().port; r(); }));
  fakeTv.unref();
  await new Promise(r => fake.listen(port => { process.env.STOCKKAR_DHAN_API_PORT = String(port); r(); }));
  S = require('../server.js')._internals;
  S.seedDhanSecurityMap(Object.fromEntries(Object.entries(SECURITIES).flatMap(([id, sym]) => [[sym, id], ['NSE:' + sym, id]])));
  app = http.createServer(S.handleRequest);
  await new Promise(r => app.listen(0, '127.0.0.1', () => { appPort = app.address().port; r(); }));
  app.unref();
});
after(() => {
  https.request = realRequest;
  app.closeAllConnections();
  return new Promise(r => app.close(() => fakeTv.close(() => fake.close(() => r()))));
});
beforeEach(() => {
  S.writeOrderLog([]);
  tvHeld.length = 0;
  tvAsked = 0;
});

test('on a UTC clock the running lock is stamped with the real moment, and the next tick waits for the check in flight', { timeout: 60000 }, async () => {
  assert.equal(new Date().getTimezoneOffset(), 0, 'this file runs on the server\'s UTC clock');
  const SYMS = ['INFY', 'WIPRO', 'GAIL'];
  writeJob(SYMS);
  tick();
  await until(() => tvHeld.length === 1, 'the first scan to reach TradingView');
  const lock = job().lastResult;
  assert.equal(lock.status, 'running');
  assert.ok(Math.abs(Date.parse(lock.at) - Date.now()) < 60000, 'the lock is stamped now, not 5.5 h ahead: ' + lock.at);
  assert.ok(Math.abs(Date.parse(job().lastRunAt) - Date.now()) < 60000, 'lastRunAt is the real moment too');

  tick();                                         // 30 seconds later, the first check still waiting on TradingView
  assert.equal(job().checkCount, 1, 'the second tick did not start another check');
  await finishChecks();
  assert.equal(tvAsked, 1, 'TradingView was asked once');

  assert.equal(buysFor(SYMS).length, 3, 'one BUY per stock');
  const rows = rowsFor(SYMS);
  assert.equal(rows.length, 3, 'three entries and no refused rows: ' + rows.map(r => r.symbol + ' ' + String(r.rejectionReason || r.status).slice(0, 60)).join(' | '));
  assert.ok(rows.every(r => !r.rejectionReason), 'nothing was refused');
  const j = job();
  assert.equal(j.lastResult.status, 'monitoring', 'the algo keeps monitoring: ' + JSON.stringify(j.lastResult).slice(0, 200));
  assert.ok(!j.haltedDate, 'and is not paused for the day');
});

test('Run now during a check in flight says "already running" instead of starting a second one', { timeout: 60000 }, async () => {
  const SYMS = ['TCS', 'HDFCBANK'];
  writeJob(SYMS);
  tick();
  await until(() => tvHeld.length === 1, 'the scan to reach TradingView');
  const out = await runNow();
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.busy, 1, 'reported busy: ' + JSON.stringify(out));
  assert.equal(out.triggered, 0, 'nothing triggered');
  assert.equal(job().lastResult.status, 'running', 'the live check keeps its lock');
  await finishChecks();
  assert.equal(tvAsked, 1, 'no second scan');
  assert.equal(rowsFor(SYMS).length, 2);
  assert.ok(!job().haltedDate);
});

test('a lock nobody will clear still expires: older than 10 minutes, or stamped ahead by an older version', { timeout: 60000 }, async () => {
  const SYMS = ['ITC'];
  for (const at of [new Date(Date.now() - 11 * 60 * 1000), new Date(Date.now() + 5.5 * 3600 * 1000)]) {
    S.writeOrderLog([]);
    tvHeld.length = 0; tvAsked = 0;
    writeJob(SYMS, { monitorDate: '', lastResult: { status: 'running', at: at.toISOString(), message: 'Checking criteria' } });
    tick();
    await until(() => tvHeld.length === 1, 'a fresh check to start over the dead lock (' + at.toISOString() + ')');
    assert.equal(job().checkCount, 1);
    await finishChecks();
    assert.equal(job().lastResult.status, 'monitoring');
    fake.st.orders.length = 0;                     // the second round buys ITC afresh
  }
});

test('a lock younger than 10 minutes, left by a check that is still alive, is respected', { timeout: 60000 }, async () => {
  const SYMS = ['RELIANCE'];
  writeJob(SYMS, { monitorDate: '', lastResult: { status: 'running', at: new Date(Date.now() - 2 * 60 * 1000).toISOString(), message: 'Checking criteria' } });
  tick();
  await wait(200);
  assert.equal(tvAsked, 0, 'no scan started');
  assert.equal(job().lastResult.status, 'running', 'the lock stands');
});
