'use strict';
// test/backup.replace.test.js - a server set up from a backup takes a NEWER
// backup on top, through the REAL route (2026-12-01).
//
// Owner, moving to a new server: "Cant we upload backup again. i want today's
// backup i did yesterday's first". Yesterday's file brought 4 open positions
// in, and the guard ("Restore is for a NEW server") then refused today's. A
// server whose data came from a backup may now take another one - unless a
// position this server opened itself would be left unmanaged, or the file is
// older than what the server already has.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const backup = require('../backup');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-replace-'));
const write = (n, v) => fs.writeFileSync(path.join(dataDir, n), typeof v === 'string' ? v : JSON.stringify(v));
const read = (n) => fs.readFileSync(path.join(dataDir, n), 'utf8');
write('order_log.json', []);
write('telegram.json', { enabled: false });
Object.assign(process.env, { STOCKKAR_LICENCE_ENFORCE: '0', STOCKKAR_DATA_DIR: dataDir, STOCKKAR_TEST_INTERNALS: '1' });

// Rows as the engine writes them. Open = a live order id and no exit yet.
const row = (id, symbol, recordedAt, extra) => ({ id, broker: 'dhan', symbol: 'NSE:' + symbol, action: 'BUY', qty: 5,
  orderId: 'ENTRY:' + id + ' | FOREVER:' + id, status: 'DHAN ENTRY + FOREVER OCO', recordedAt, ...(extra || {}) });
const closed = (r, closedAt) => ({ ...r, status: 'DHAN SL HIT', exitType: 'SL HIT', closedAt });
const INFY = row('y-infy', 'INFY', '2026-11-20T04:00:00.000Z');
const TCS = row('y-tcs', 'TCS', '2026-11-25T04:00:00.000Z');
const HDFC = row('y-hdfc', 'HDFCBANK', '2026-11-27T04:00:00.000Z');
const DLF = row('y-dlf', 'DLF', '2026-11-28T04:00:00.000Z');
const LODHA = closed(row('y-lodha', 'LODHA', '2026-11-10T04:00:00.000Z'), '2026-11-18T09:00:00.000Z');
const RELIANCE = row('t-rel', 'RELIANCE', '2026-12-01T04:10:00.000Z');          // the old server bought it today
// Yesterday's backup: 4 open. Today's: TCS stopped out, RELIANCE bought.
const YESTERDAY = [INFY, TCS, HDFC, DLF, LODHA];
const TODAY = [INFY, closed(TCS, '2026-12-01T05:00:00.000Z'), HDFC, DLF, LODHA, RELIANCE];
const RESTORED_AT = '2026-12-01T12:00:00.000Z';                                 // yesterday's file went in at 5:30 pm IST

function backupOf(rows, extraFiles) {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-replace-src-'));
  const put = (n, v) => fs.writeFileSync(path.join(src, n), typeof v === 'string' ? v : JSON.stringify(v));
  if (rows !== null) put('order_log.json', rows);
  put('algo_schedule.json', { jobs: [{ id: 'job-1', enabled: true, config: { algoName: 'Swing' } }] });
  put('dhan_token.json', { clientId: 'SRCCLIENT', token: 'src-token-' + rows?.length });
  for (const [n, v] of Object.entries(extraFiles || {})) put(n, v);
  return backup.pack(src, { now: new Date('2026-12-01T12:30:00.000Z') }).buffer;
}
const keptFiles = () => fs.readdirSync(dataDir).filter(n => /^pre-restore-.*\.json\.gz$/.test(n)).sort();
// This server's state: its trade log, and when (if ever) a backup came in.
function serverHas(rows, restoredAtIso) {
  for (const n of keptFiles()) fs.unlinkSync(path.join(dataDir, n));
  write('order_log.json', rows);
  try { fs.unlinkSync(path.join(dataDir, 'order_log.json.bak')); } catch { /* none yet */ }
  if (restoredAtIso) {
    write('pre-restore-' + restoredAtIso.replace(/[:.]/g, '-') + '.json.gz', backup.pack(fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-empty-'))).buffer);
  }
}

let S, app, appPort, cookie = '', restarts = 0;
function call(method, pathname, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const h = { 'content-type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json', 'content-length': Buffer.byteLength(payload), ...(cookie ? { cookie } : {}) };
    const req = http.request({ hostname: '127.0.0.1', port: appPort, path: pathname, method, headers: h }, (res) => {
      let d = ''; res.on('data', c => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, raw: d, headers: res.headers, body: (() => { try { return JSON.parse(d); } catch { return null; } })() }));
    });
    req.on('error', reject);
    if (payload.length) req.write(payload);
    req.end();
  });
}
const upload = (buffer) => call('POST', '/backup/restore?id=replaceup01&part=0&parts=1', buffer);
const logIds = () => JSON.parse(read('order_log.json')).map(r => r.id);
// A refusal changes nothing: same trade log, no restart, nothing new kept aside.
async function refused(buffer, pattern) {
  const before = { log: read('order_log.json'), kept: keptFiles(), restarts };
  const r = await upload(buffer);
  assert.equal(r.body.ok, false, r.raw);
  assert.match(r.body.error, pattern);
  assert.match(r.body.error, /nothing was changed/);
  assert.equal(read('order_log.json'), before.log, 'the trade log is untouched');
  assert.deepEqual(keptFiles(), before.kept, 'nothing was restored, so nothing was kept aside');
  assert.equal(restarts, before.restarts, 'no restart');
  return r.body.error;
}

before(async () => {
  S = require('../server.js')._internals;
  S.setRestoreRestartHook(() => { restarts++; });
  app = http.createServer(S.handleRequest);
  await new Promise(r => app.listen(0, '127.0.0.1', () => { appPort = app.address().port; r(); }));
  const setup = await call('POST', '/app-lock/setup', { pin: '654321', dob: '1990-01-01' });
  assert.equal(setup.status, 200, setup.raw);
  cookie = String(setup.headers['set-cookie'][0]).split(';')[0];
});
after(() => new Promise(r => app.close(() => r())));

test('lastRestoreAt: the newest pre-restore file says when; a renamed one counts by its file time; none = never', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-lra-'));
  assert.equal(backup.lastRestoreAt(dir), null);
  assert.equal(backup.lastRestoreAt(path.join(dir, 'missing')), null);
  fs.writeFileSync(path.join(dir, 'pre-restore-2026-11-30T10-00-00-000Z.json.gz'), 'x');
  fs.writeFileSync(path.join(dir, 'pre-restore-2026-12-01T12-00-00-000Z.json.gz'), 'x');
  fs.writeFileSync(path.join(dir, 'order_log.json'), '[]');
  assert.equal(backup.lastRestoreAt(dir).toISOString(), '2026-12-01T12:00:00.000Z');
  const odd = path.join(dir, 'pre-restore-copy.json.gz');
  fs.writeFileSync(odd, 'x');
  const t = new Date('2026-12-05T08:00:00.000Z');
  fs.utimesSync(odd, t, t);
  assert.equal(backup.lastRestoreAt(dir).toISOString(), t.toISOString());
});

test('a server never set up from a backup is still refused - Restore is for a NEW server', async () => {
  serverHas(YESTERDAY, null);
  await refused(backupOf(TODAY), /^This server is already managing 4 open positions\. Restore is for a NEW server - nothing was changed\.$/);
});

test('OWNER\'S CASE: yesterday\'s backup went in first - today\'s replaces it, and what it replaced is kept', async () => {
  serverHas(YESTERDAY, RESTORED_AT);
  const r = await upload(backupOf(TODAY));
  assert.equal(r.body.ok, true, r.raw);
  assert.equal(r.body.restarting, true);
  assert.equal(r.body.replacedRestoreAt, RESTORED_AT);
  assert.equal(r.body.openBefore, 4, 'INFY, TCS, HDFCBANK, DLF');
  assert.equal(r.body.openPositions, 4, 'INFY, HDFCBANK, DLF, RELIANCE');
  assert.equal(restarts, 1);
  assert.deepEqual(logIds(), TODAY.map(x => x.id), 'today\'s trade log is in');
  assert.equal(JSON.parse(read('dhan_token.json')).token, 'src-token-6');
  const kept = keptFiles();
  assert.equal(kept.length, 2, 'both restores left what they replaced');
  const replaced = backup.unpack(fs.readFileSync(path.join(dataDir, kept[1])));
  assert.deepEqual(JSON.parse(replaced.files.find(f => f.name === 'order_log.json').data).map(x => x.id), YESTERDAY.map(x => x.id),
    'yesterday\'s state is kept aside, not lost');
  // and once more: the second restore is now the one to replace
  assert.ok(backup.lastRestoreAt(dataDir) > new Date(RESTORED_AT));
});

test('a position this server opened itself since its restore, missing from the backup, blocks it', async () => {
  const OWN = row('own-axis', 'AXISBANK', '2026-12-01T12:20:00.000Z');          // after the restore: this server's own
  serverHas([OWN, ...YESTERDAY], RESTORED_AT);
  const err = await refused(backupOf(TODAY), /this server has opened AXISBANK itself\. This backup does not have that position, so restoring it would leave it unmanaged/);
  assert.match(err, /^Since it was set up from a backup on 1 Dec 2026, 5:30 pm,/);
  assert.match(err, /check your broker for shares bought twice/);
});

test('...but not when the backup has it (a backup this server made after that trade)', async () => {
  const OWN = row('own-axis', 'AXISBANK', '2026-12-01T12:20:00.000Z');
  serverHas([OWN, ...YESTERDAY], RESTORED_AT);
  const r = await upload(backupOf([OWN, ...YESTERDAY]));
  assert.equal(r.body.ok, true, r.raw);
  assert.equal(r.body.openPositions, 5);
});

test('a position that came in with the earlier restore may be missing from the newer backup (the old server let it go)', async () => {
  serverHas(YESTERDAY, RESTORED_AT);
  const r = await upload(backupOf(TODAY.filter(x => x.id !== 'y-tcs')));
  assert.equal(r.body.ok, true, r.raw);
});

test('going BACK is refused: a position closed here but open in the file means the file is older', async () => {
  serverHas(TODAY, RESTORED_AT);                                                  // today's went in first this time
  await refused(backupOf(YESTERDAY), /^This backup is older than what this server already has: TCS is closed here but still open in the backup\. Choose a newer backup/);
});

test('a backup whose trade log cannot be read cannot replace open positions', async () => {
  serverHas(YESTERDAY, RESTORED_AT);
  await refused(backupOf(null, { 'order_log.json': 'this is not json' }), /The trade log in this backup could not be read/);
  await refused(backupOf(null, { 'order_log.json': { nope: true } }), /The trade log in this backup could not be read/);
});

test('paper (test mode) rows never block a restore', async () => {
  const PAPER = row('paper-1', 'SBIN', '2026-12-01T12:20:00.000Z', { testMode: true, source: 'test' });
  serverHas([PAPER, ...YESTERDAY], RESTORED_AT);
  const r = await upload(backupOf(TODAY));
  assert.equal(r.body.ok, true, r.raw);
});

test('a NEW server with nothing open restores exactly as before, and hears how many positions came in', async () => {
  serverHas([], null);
  const r = await upload(backupOf(TODAY));
  assert.equal(r.body.ok, true, r.raw);
  assert.equal(r.body.openPositions, 4);
  assert.equal(r.body.replacedRestoreAt, undefined);
  assert.equal(r.body.openBefore, undefined);
  assert.deepEqual(logIds(), TODAY.map(x => x.id));
});
