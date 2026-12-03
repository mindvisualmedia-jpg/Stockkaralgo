'use strict';
// test/applock.sessions.test.js - an App Lock sign-in survives a restart of the
// REAL server process (2026-12-03).
//
// Owner's screenshot, 2 Dec: Running Algos read "Schedule status unavailable:
// App is locked. Enter your App Lock PIN." in the middle of the trading day.
// Sessions lived only in the process, so every restart (an update, a restore, a
// crash, pm2's 350 MB memory restart) signed the owner out. They are now kept
// in a box-only file as the SHA-256 of the cookie. "Lock app" still signs this
// browser out, and a PIN change or reset now signs every other browser out.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');
const backup = require('../backup');

const REPO = path.join(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockkar-applock-'));
fs.writeFileSync(path.join(dataDir, 'telegram.json'), JSON.stringify({ enabled: false }));
const SESSIONS = path.join(dataDir, 'app_lock_sessions.json');
const PIN = '246810', NEW_PIN = '135791', DOB = '1990-01-01';   // test values for a throwaway data folder

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.on('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
function call(port, method, pathname, body, cookie) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), ...(cookie ? { cookie } : {}) };
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers }, (res) => {
      let d = ''; res.on('data', c => (d += c));
      res.on('end', () => {
        const set = (res.headers['set-cookie'] || []).map(c => String(c).split(';')[0]).find(c => /^stockkar_app_session=./.test(c)) || '';
        resolve({ status: res.statusCode, raw: d, cookie: set, body: (() => { try { return JSON.parse(d); } catch { return null; } })() });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// The real server, as pm2 runs it: its own process on the data folder.
let box = null;
async function boot() {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', STOCKKAR_DATA_DIR: dataDir, STOCKKAR_LICENCE_ENFORCE: '0', STOCKKAR_SELF_HEAL: '0' };
  delete env.STOCKKAR_TEST_INTERNALS;
  for (const b of ['DHAN', 'KITE', 'FYERS', 'ANGEL']) Object.assign(env, { ['STOCKKAR_' + b + '_API_HOST']: '127.0.0.1', ['STOCKKAR_' + b + '_API_PROTO']: 'http', ['STOCKKAR_' + b + '_API_PORT']: '9' });
  const child = spawn(process.execPath, ['server.js'], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', d => (log += d));
  child.stderr.on('data', d => (log += d));
  const exited = new Promise(r => child.on('exit', r));
  const started = Date.now();
  for (;;) {
    try { if ((await call(port, 'GET', '/app-lock/status')).status === 200) break; } catch (e) { /* not listening yet */ }
    if (child.exitCode !== null || Date.now() - started > 60000) throw new Error('the server did not start:\n' + log.slice(-2000));
    await new Promise(r => setTimeout(r, 150));
  }
  box = { port, child, exited, log: () => log };
  return box;
}
async function restart() {
  if (box) { box.child.kill(); await box.exited; box = null; }
  return boot();
}
after(async () => { if (box) { box.child.kill(); await box.exited; } });

const statusWith = async (cookie) => (await call(box.port, 'GET', '/algo-schedule/status', undefined, cookie)).status;

let A = '';   // the owner's browser
test('a sign-in survives a restart - the file holds no usable cookie and never travels in a backup', async () => {
  await boot();
  const setup = await call(box.port, 'POST', '/app-lock/setup', { pin: PIN, dob: DOB });
  assert.equal(setup.status, 200, setup.raw);
  A = setup.cookie;
  assert.match(A, /^stockkar_app_session=[0-9a-f]{64}$/);
  assert.equal(await statusWith(A), 200);
  assert.equal(await statusWith(''), 401, 'no cookie: locked');
  const file = fs.readFileSync(SESSIONS, 'utf8');
  assert.ok(!file.includes(A.split('=')[1]), 'only a hash of the cookie is kept');
  assert.equal(Object.keys(JSON.parse(file).sessions).length, 1);
  assert.equal(backup.isBoxOnly('app_lock_sessions.json'), true, 'sessions never go into the Telegram backup');
  if (process.platform !== 'win32') assert.equal(fs.statSync(SESSIONS).mode & 0o777, 0o600);

  await restart();
  assert.equal(await statusWith(A), 200, 'still signed in after the restart');
  assert.equal((await call(box.port, 'GET', '/app-lock/status', undefined, A)).body.unlocked, true);
});

test('changing the PIN signs every OTHER browser out - this one stays in, also after a restart', async () => {
  const login = await call(box.port, 'POST', '/app-lock/login', { pin: PIN });
  assert.equal(login.status, 200, login.raw);
  const B = login.cookie;
  assert.equal(await statusWith(B), 200);
  const change = await call(box.port, 'POST', '/app-lock/reconfigure', { pin: NEW_PIN, dob: DOB }, A);
  assert.equal(change.body.ok, true, change.raw);
  assert.equal(await statusWith(A), 200, 'the browser that changed it stays in');
  assert.equal(await statusWith(B), 401, 'the other browser is out');
  await restart();
  assert.equal(await statusWith(A), 200);
  assert.equal(await statusWith(B), 401, 'and stays out after a restart');
});

test('"Lock app" signs this browser out for good - a restart does not bring it back', async () => {
  const out = await call(box.port, 'POST', '/app-lock/logout', {}, A);
  assert.equal(out.status, 200, out.raw);
  assert.equal(await statusWith(A), 401);
  await restart();
  assert.equal(await statusWith(A), 401);
});

test('a forgotten-PIN reset signs everyone out; the browser that reset it is signed in', async () => {
  const C = (await call(box.port, 'POST', '/app-lock/login', { pin: NEW_PIN })).cookie;
  assert.equal(await statusWith(C), 200);
  const reset = await call(box.port, 'POST', '/app-lock/recover', { dob: DOB, pin: PIN });
  assert.equal(reset.status, 200, reset.raw);
  assert.equal(await statusWith(C), 401, 'the old sign-in is gone');
  assert.equal(await statusWith(reset.cookie), 200, 'the new one works');
  await restart();
  assert.equal(await statusWith(C), 401);
  assert.equal(await statusWith(reset.cookie), 200);
});

test('at start an expired, an over-long or a garbled entry is ignored, and a broken file never stops the box', async () => {
  const D = (await call(box.port, 'POST', '/app-lock/login', { pin: PIN })).cookie;
  const saved = JSON.parse(fs.readFileSync(SESSIONS, 'utf8')).sessions;
  const crypto = require('crypto');
  const key = (c) => crypto.createHash('sha256').update(c.split('=')[1]).digest('hex');
  const E = 'stockkar_app_session=' + 'e'.repeat(64), F = 'stockkar_app_session=' + 'f'.repeat(64);
  box.child.kill(); await box.exited; box = null;
  fs.writeFileSync(SESSIONS, JSON.stringify({ sessions: { ...saved,
    [key(E)]: Date.now() - 1000,                                   // expired
    [key(F)]: Date.now() + 30 * 24 * 3600 * 1000,                  // longer than any real session
    'not-a-hash': Date.now() + 3600 * 1000 } }));
  await boot();
  assert.equal(await statusWith(D), 200, 'a live session comes back');
  assert.equal(await statusWith(E), 401, 'an expired one does not');
  assert.equal(await statusWith(F), 401, 'nor one that claims to last a month');
  box.child.kill(); await box.exited; box = null;
  fs.writeFileSync(SESSIONS, '{ this is not json');
  await boot();
  assert.equal(await statusWith(D), 401, 'an unreadable file just means: enter the PIN again');
  const again = await call(box.port, 'POST', '/app-lock/login', { pin: PIN });
  assert.equal(again.status, 200, again.raw);
  assert.equal(await statusWith(again.cookie), 200);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(SESSIONS, 'utf8')), 'the next sign-in rewrites it whole');
});
