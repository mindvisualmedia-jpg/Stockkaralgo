'use strict';
// ALGOS FOLLOW THE ACTIVE BROKER (2026-12-14). A customer switched Zerodha ->
// Dhan: the header said "Dhan: active", but his algo failed "Zerodha token
// expired" - and a new algo he made came out on Zerodha too. Each algo kept
// the broker it was saved with, a switch moved none, and a new algo took the
// page's broker picker, which a tab opened before the switch still had on
// Zerodha. With one active broker an algo anywhere else can never enter.
//
// The real routes (over HTTP, behind App Lock) and the real scheduler.
// Test values only: a throwaway data dir and made-up ids and tokens.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const vm = require('vm');
const P = require('../broker-policy.js');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-brokerfollow-'));
const SCHEDULE = path.join(dataDir, 'algo_schedule.json');
const stamp = new Date().toISOString();
const DHAN = { clientId: '1100223344', token: 'dhan-test-token' };
const KITE = { clientId: 'kitetestkey', accessToken: 'kite-test-token' };
fs.writeFileSync(path.join(dataDir, 'dhan_token.json'), JSON.stringify({ ...DHAN, savedAt: stamp, updatedAt: stamp }));
fs.writeFileSync(path.join(dataDir, 'broker_tokens.json'), JSON.stringify({ brokers: { zerodha: { ...KITE, savedAt: stamp, updatedAt: stamp } } }));
fs.writeFileSync(path.join(dataDir, 'order_log.json'), '[]');
fs.writeFileSync(SCHEDULE, JSON.stringify({ jobs: [] }));
// Every broker host is a closed local port: nothing here may reach a broker.
const CLOSED = {};
for (const k of ['DHAN', 'KITE', 'FYERS', 'ANGEL']) Object.assign(CLOSED, { ['STOCKKAR_' + k + '_API_HOST']: '127.0.0.1', ['STOCKKAR_' + k + '_API_PROTO']: 'http', ['STOCKKAR_' + k + '_API_PORT']: '9' });
delete process.env.STOCKKAR_ONE_BROKER_ENFORCE;
Object.assign(process.env, { STOCKKAR_LICENCE_ENFORCE: '0', STOCKKAR_DATA_DIR: dataDir, STOCKKAR_TEST_INTERNALS: '1', STOCKKAR_TELEGRAM_DISABLED: '1', ...CLOSED });

let S, app, appPort, cookie = '';
function call(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : '';
    const req = http.request({ hostname: '127.0.0.1', port: appPort, path: pathname, method,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...(cookie ? { cookie } : {}) } }, (res) => {
      let d = ''; res.on('data', c => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, raw: d, headers: res.headers, body: (() => { try { return JSON.parse(d); } catch { return null; } })() }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function until(fn, what, ms = 20000) {
  const t0 = Date.now();
  while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + what); await wait(20); }
}
function istWallNow() {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return d;
}

const creds = (broker) => broker === 'zerodha' ? { dhanClient: KITE.clientId, dhanToken: KITE.accessToken }
  : broker === 'dhan' ? { dhanClient: DHAN.clientId, dhanToken: DHAN.token } : {};
const cfg = (name, broker, extra) => ({ algoName: name, screenerSlug: 'slug-' + name.toLowerCase().replace(/\W+/g, '-'),
  runTime: '09:15', endTime: '15:00', checkIntervalMinutes: 5, broker, segment: 'CNC',
  slMethod: 'pct', slPct: 5, t1Pct: 10, t1Qty: 50, t2Pct: 20, stockkarToken: 'SKTEST', ...creds(broker), ...(extra || {}) });
const job = (id, name, broker, extra, top) => ({ id, enabled: true, status: 'active', createdAt: stamp, updatedAt: stamp, config: cfg(name, broker, extra), ...(top || {}) });
const writeJobs = (list) => S.writeAlgoSchedule({ jobs: list });
const jobs = () => Object.fromEntries(S.readAlgoSchedule().jobs.map(j => [j.id, j]));
const row = (jobId, status) => ({ id: 'row-' + jobId, jobId, source: 'auto', symbol: 'INFY', orderId: 'OID-' + jobId,
  status, broker: 'zerodha', qty: 1, entryPrice: 100, slPrice: 95, targetPrice: 110, recordedAt: stamp });
const activeIs = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'active_broker.json'), 'utf8')).broker;

before(async () => {
  S = require('../server.js')._internals;
  app = http.createServer(S.handleRequest);
  await new Promise(res => app.listen(0, '127.0.0.1', () => { appPort = app.address().port; res(); }));
  const setup = await call('POST', '/app-lock/setup', { pin: '654321', dob: '1990-01-01' });
  assert.equal(setup.status, 200, setup.raw);
  cookie = String(setup.headers['set-cookie'][0]).split(';')[0];
});
after(() => new Promise(res => app.close(() => res())));

test('policy: a new or edited algo is saved on the active broker in one-broker mode, as sent otherwise', () => {
  const one = { activeBroker: 'dhan', multiBroker: false, enforce: true };
  assert.equal(P.newAlgoBroker({ requested: 'zerodha', ...one }), 'dhan', 'the stale page said Zerodha');
  assert.equal(P.newAlgoBroker({ requested: 'dhan', ...one }), 'dhan');
  assert.equal(P.newAlgoBroker({ requested: 'zerodha', ...one, multiBroker: true }), 'zerodha', 'multibroker add-on: their choice');
  assert.equal(P.newAlgoBroker({ requested: 'zerodha', ...one, enforce: false }), 'zerodha', 'escape hatch: as before');
  assert.equal(P.newAlgoBroker({ requested: 'zerodha', ...one, activeBroker: null }), 'zerodha', 'nothing recorded: as before');
  assert.equal(P.newAlgoBroker({ requested: 'zerodha', ...one, activeBroker: 'upstox' }), 'zerodha', 'Upstox runs no algos');
  assert.equal(P.newAlgoBroker({ requested: undefined, ...one, activeBroker: null }), 'dhan', 'no broker sent = Dhan, as before');
});

test('policy: an algo follows the active broker once it holds nothing on its own', () => {
  const one = { activeBroker: 'dhan', multiBroker: false, enforce: true };
  let asked = 0;
  const rows = (n) => () => { asked++; return n; };
  assert.deepEqual(P.algoBrokerFollow({ ...one, algoBroker: 'zerodha', segment: 'CNC', openRows: rows(0) }), { move: true, to: 'dhan' });
  assert.deepEqual(P.algoBrokerFollow({ ...one, algoBroker: 'zerodha', segment: 'CNC', openRows: rows(2) }), { move: false, to: 'dhan', reason: 'open', open: 2 });
  asked = 0;
  assert.equal(P.algoBrokerFollow({ ...one, algoBroker: 'dhan', openRows: rows(5) }).reason, 'same');
  assert.equal(P.algoBrokerFollow({ ...one, algoBroker: undefined, openRows: rows(5) }).reason, 'same', 'no broker saved = Dhan');
  assert.equal(P.algoBrokerFollow({ ...one, algoBroker: 'zerodha', multiBroker: true, openRows: rows(0) }).reason, 'free');
  assert.equal(P.algoBrokerFollow({ ...one, algoBroker: 'zerodha', enforce: false, openRows: rows(0) }).reason, 'free');
  assert.equal(P.algoBrokerFollow({ ...one, algoBroker: 'zerodha', activeBroker: null, openRows: rows(0) }).reason, 'free');
  assert.equal(P.algoBrokerFollow({ ...one, algoBroker: 'zerodha', activeBroker: 'upstox', openRows: rows(0) }).reason, 'unsupported');
  assert.equal(asked, 0, 'the order log is read only when the answer needs it');
  assert.equal(P.algoBrokerFollow({ ...one, algoBroker: 'dhan', activeBroker: 'fyers', segment: 'MTF', openRows: 0 }).reason, 'mtf');
  assert.deepEqual(P.algoBrokerFollow({ ...one, algoBroker: 'dhan', activeBroker: 'zerodha', segment: 'MTF', openRows: 0 }), { move: true, to: 'zerodha' }, 'Zerodha offers MTF');
});

test('the customer\'s case: switching Zerodha -> Dhan moves the algos that hold nothing; the dry run changes nothing', async () => {
  S.writeActiveBroker('zerodha', 'user');
  const today = istWallNow().toISOString().slice(0, 10);
  writeJobs([
    job('job-a', 'Stock A 11', 'zerodha', null, { lastResult: { status: 'failed', at: stamp, error: 'Zerodha token expired. Generate today access token and save Settings.' }, haltedDate: today, haltedReason: 'token', consecFailedScans: 4 }),
    job('job-b', 'Holds one', 'zerodha'),
    job('job-c', 'Cancelled', 'zerodha', null, { enabled: false, status: 'cancelled' }),
    job('job-d', 'Already Dhan', 'dhan'),
    job('job-p', 'Paused', 'zerodha', null, { enabled: false, status: 'paused' }),
  ]);
  S.writeOrderLog([row('job-b', 'TRADED'), { ...row('job-a', 'TARGET HIT'), id: 'row-a-closed' }]);

  const before = fs.readFileSync(SCHEDULE, 'utf8');
  const dry = await call('POST', '/broker/active', { broker: 'dhan', preview: true });
  assert.equal(dry.body && dry.body.ok, true, dry.raw);
  assert.deepEqual(dry.body.algos, { activeBroker: 'dhan', moved: ['Stock A 11', 'Paused'],
    waiting: [{ name: 'Holds one', open: 1, from: 'zerodha' }], stuck: [] });
  assert.equal(fs.readFileSync(SCHEDULE, 'utf8'), before, 'the dry run wrote nothing');
  assert.equal(activeIs(), 'zerodha', 'and switched nothing');

  const r = await call('POST', '/broker/active', { broker: 'dhan' });
  assert.equal(r.body && r.body.ok, true, r.raw);
  assert.deepEqual(r.body.algos.moved, ['Stock A 11', 'Paused']);
  assert.equal(activeIs(), 'dhan');
  const j = jobs();
  assert.equal(j['job-a'].config.broker, 'dhan', 'his algo is on Dhan now');
  assert.deepEqual([j['job-a'].config.dhanClient, j['job-a'].config.dhanToken], [DHAN.clientId, DHAN.token], 'with the Dhan login, not the Kite key');
  assert.equal(j['job-a'].brokerMovedFrom, 'zerodha');
  assert.equal(j['job-a'].lastResult, null, 'the old broker\'s "token expired" is gone');
  assert.deepEqual([j['job-a'].haltedDate, j['job-a'].haltedReason, j['job-a'].consecFailedScans], ['', '', 0], 'the old broker\'s halt is lifted');
  assert.equal(j['job-p'].config.broker, 'dhan', 'a paused algo moves too');
  assert.equal(j['job-b'].config.broker, 'zerodha', 'still holds a Zerodha position: it finishes there first');
  assert.deepEqual([j['job-b'].config.dhanClient, j['job-b'].config.dhanToken], [KITE.clientId, KITE.accessToken], 'untouched');
  assert.equal(j['job-c'].config.broker, 'zerodha', 'a cancelled algo is left alone');
  assert.equal(j['job-d'].brokerMovedFrom, undefined, 'an algo already on Dhan is not touched');

  const st = await call('GET', '/algo-schedule/status');
  const byId = Object.fromEntries(st.body.jobs.map(x => [x.id, x]));
  assert.equal(byId['job-a'].brokerFollow, null);
  assert.equal(byId['job-a'].brokerMovedFrom, 'zerodha', 'the card can say it moved');
  assert.deepEqual(byId['job-b'].brokerFollow, { to: 'dhan', reason: 'open', open: 1 }, 'the card says why it is still on Zerodha');
  assert.equal(byId['job-c'].brokerFollow, null);
  assert.equal(byId['job-d'].brokerFollow, null);
});

test('an MTF algo stays where it is when the new broker has no MTF; a CNC one moves', async () => {
  S.writeActiveBroker('dhan', 'user');
  S.writeOrderLog([]);
  writeJobs([job('job-m', 'MTF algo', 'dhan', { segment: 'MTF' }), job('job-n', 'CNC algo', 'dhan')]);
  const r = await call('POST', '/broker/active', { broker: 'fyers' });
  assert.equal(r.body && r.body.ok, true, r.raw);
  assert.deepEqual(r.body.algos.stuck, [{ name: 'MTF algo', reason: 'mtf', from: 'dhan' }]);
  const j = jobs();
  assert.equal(j['job-m'].config.broker, 'dhan', 'never quietly turned into a FYERS algo it cannot run');
  assert.equal(j['job-n'].config.broker, 'fyers');
  assert.deepEqual([j['job-n'].config.dhanClient, j['job-n'].config.dhanToken], ['', ''], 'no FYERS login saved: none borrowed from Dhan');
});

test('a new algo from a page opened before the switch is saved on the active broker', async () => {
  S.writeActiveBroker('dhan', 'user');
  writeJobs([]);
  const r = await call('POST', '/algo-schedule', { enabled: true, config: cfg('New from stale tab', 'zerodha') });
  assert.equal(r.body && r.body.ok, true, r.raw);
  const saved = jobs()[r.body.id];
  assert.equal(saved.config.broker, 'dhan', 'the page still said Zerodha');
  assert.deepEqual([saved.config.dhanClient, saved.config.dhanToken], [DHAN.clientId, DHAN.token]);
});

test('with the one-broker rule switched off, a new algo keeps the page\'s broker and a switch moves nothing', async () => {
  process.env.STOCKKAR_ONE_BROKER_ENFORCE = '0';
  try {
    S.writeActiveBroker('dhan', 'user');
    S.writeOrderLog([]);
    writeJobs([job('job-z', 'Zerodha by choice', 'zerodha')]);
    const r = await call('POST', '/algo-schedule', { enabled: true, config: cfg('Another Zerodha', 'zerodha') });
    assert.equal(r.body && r.body.ok, true, r.raw);
    assert.equal(jobs()[r.body.id].config.broker, 'zerodha');
    const sw = await call('POST', '/broker/active', { broker: 'dhan' });
    assert.deepEqual([sw.body.algos.moved, sw.body.algos.waiting, sw.body.algos.stuck], [[], [], []]);
    assert.equal(jobs()['job-z'].config.broker, 'zerodha');
  } finally { delete process.env.STOCKKAR_ONE_BROKER_ENFORCE; }
});

test('a licence key installed but not valid right now moves nothing - a Multi-broker owner keeps the layout through a licence problem', async () => {
  const LIC = path.join(dataDir, 'license.json');
  fs.writeFileSync(LIC, JSON.stringify({ key: 'not-a-real-licence-key' }));
  S.entitlements(true);
  try {
    assert.deepEqual([S.entitlements().license.installed, S.entitlements().license.valid], [true, false], 'the test box really is in that state');
    S.writeActiveBroker('dhan', 'user');
    S.writeOrderLog([]);
    writeJobs([job('job-k', 'Kite by choice', 'zerodha')]);
    const sw = await call('POST', '/broker/active', { broker: 'dhan' });
    assert.equal(sw.body && sw.body.ok, true, sw.raw);
    assert.deepEqual(sw.body.algos.moved, []);
    assert.equal(jobs()['job-k'].config.broker, 'zerodha');
    const st = await call('GET', '/algo-schedule/status');
    assert.equal(st.body.jobs.find(x => x.id === 'job-k').brokerFollow, null, 'the card promises no move');
    const r = await call('POST', '/algo-schedule', { enabled: true, config: cfg('New while unsure', 'zerodha') });
    assert.equal(r.body && r.body.ok, true, r.raw);
    assert.equal(jobs()[r.body.id].config.broker, 'zerodha', 'saved as sent, as before');
  } finally {
    fs.rmSync(LIC, { force: true });
    S.entitlements(true);
  }
  assert.equal(S.entitlements().license.installed, false);
  const sw2 = await call('POST', '/broker/active', { broker: 'dhan' });
  assert.deepEqual(sw2.body.algos.moved, ['Kite by choice', 'New while unsure'], 'licence sorted: they follow');
});

test('an edit saves the algo on the active broker - but one still holding positions on its own broker stays until they close', async () => {
  S.writeActiveBroker('dhan', 'user');
  writeJobs([job('job-e', 'Stale edit', 'zerodha'), job('job-h', 'Holding', 'zerodha')]);
  S.writeOrderLog([row('job-h', 'TRADED')]);
  const e1 = await call('POST', '/algo-schedule', { id: 'job-e', action: 'edit', config: cfg('Stale edit', 'zerodha', { dhanClient: undefined, dhanToken: undefined }) });
  assert.equal(e1.body && e1.body.ok, true, e1.raw);
  const e2 = await call('POST', '/algo-schedule', { id: 'job-h', action: 'edit', config: cfg('Holding', 'dhan', { dhanClient: undefined, dhanToken: undefined }) });
  assert.equal(e2.body && e2.body.ok, true, e2.raw);
  const j = jobs();
  assert.equal(j['job-e'].config.broker, 'dhan');
  assert.deepEqual([j['job-e'].config.dhanClient, j['job-e'].config.dhanToken], [DHAN.clientId, DHAN.token], 'the Dhan login, not the Kite key');
  assert.equal(j['job-h'].config.broker, 'zerodha', 'moving now could buy a held stock again on Dhan');
  assert.deepEqual([j['job-h'].config.dhanClient, j['job-h'].config.dhanToken], [KITE.clientId, KITE.accessToken]);
});

test('the real scheduler: an algo waiting on its old broker moves at its first check after the position closes', { timeout: 60000 }, async () => {
  S.writeActiveBroker('dhan', 'user');
  // No Stockkar token: the check stops right after the broker step, before any
  // screener or broker call.
  const lazy = job('job-l', 'Lazy', 'zerodha', { runTime: '00:00', endTime: '23:59', days: 'all', stockkarToken: '' });
  writeJobs([lazy]);
  S.writeOrderLog([row('job-l', 'TRADED')]);
  const done = () => { const l = jobs()['job-l']; return l.lastRunAt && l.lastResult && l.lastResult.status !== 'running'; };

  S.checkBackendSchedule({ now: istWallNow() });
  await until(done, 'the first check');
  assert.equal(jobs()['job-l'].config.broker, 'zerodha', 'its Zerodha position is still open');

  S.writeOrderLog([row('job-l', 'TARGET HIT')]);
  const again = S.readAlgoSchedule();
  Object.assign(again.jobs[0], { nextCheckAt: null, haltedDate: '', lastRunAt: null });
  S.writeAlgoSchedule(again);
  S.checkBackendSchedule({ now: istWallNow() });
  await until(done, 'the second check');
  const l = jobs()['job-l'];
  assert.equal(l.config.broker, 'dhan', 'closed on Zerodha -> follows the switch');
  assert.equal(l.brokerMovedFrom, 'zerodha');
  assert.deepEqual([l.config.dhanClient, l.config.dhanToken], [DHAN.clientId, DHAN.token]);
});

test('the confirm box words the dry run: counts, one and many, and why an algo stays', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const start = html.indexOf('function brokerSwitchAlgoLines(');
  assert.ok(start > 0, 'the page has the function');
  let depth = 0, end = start;
  for (let i = html.indexOf('{', start); i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}' && --depth === 0) { end = i + 1; break; }
  }
  const box = {};
  vm.runInNewContext(html.slice(start, end) + '\nbox.lines = brokerSwitchAlgoLines;', {
    box, brokerDisplayName: (b) => ({ dhan: 'Dhan', zerodha: 'Zerodha Kite', fyers: 'FYERS' })[b] || 'Broker' });
  const lines = box.lines;
  assert.equal(lines(null, 'dhan'), '', 'no dry run, no algo lines');
  assert.equal(lines({ moved: [], waiting: [], stuck: [] }, 'dhan'), '');
  assert.equal(lines({ moved: ['A'], waiting: [], stuck: [] }, 'dhan'), '• 1 algo moves to Dhan now.\n');
  assert.equal(lines({ moved: ['A', 'B'], waiting: [{ name: 'C', open: 2, from: 'zerodha' }], stuck: [] }, 'dhan'),
    '• 2 algos move to Dhan now.\n• 1 algo still holds positions on Zerodha Kite: no new entries until those close, then it moves to Dhan.\n');
  assert.equal(lines({ moved: [], waiting: [{ name: 'C', open: 1, from: 'zerodha' }, { name: 'D', open: 1, from: 'zerodha' }], stuck: [] }, 'dhan'),
    '• 2 algos still hold positions on Zerodha Kite: no new entries until those close, then they move to Dhan.\n');
  assert.equal(lines({ moved: [], waiting: [{ name: 'C', open: 1, from: 'zerodha' }, { name: 'D', open: 3, from: 'angelone' }], stuck: [] }, 'dhan'),
    '• 2 algos still hold positions on their current brokers: no new entries until those close, then they move to Dhan.\n', 'two old brokers: not named as one');
  assert.equal(lines({ moved: [], waiting: [], stuck: [{ name: 'M', reason: 'mtf', from: 'dhan' }] }, 'fyers'),
    '• 1 algo stays where it is: set to MTF, which FYERS does not offer (edit to CNC to move).\n');
});
