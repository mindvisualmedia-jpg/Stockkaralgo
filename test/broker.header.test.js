'use strict';
// test/broker.header.test.js - THE BROKER BUTTON WORKS FROM ANY PAGE, ON A
// PHONE TOO (2026-12-18). Owner: "Broker login in header in mobile doesnt
// work".
//
// The header's broker button had its own copy of the Settings card's action,
// ran Settings-page code and wrote the outcome into the Settings page - out of
// sight whenever it is pressed from anywhere else - and each broker failed its
// own silent way:
//   - Dhan looked for a copy of the token that only the browser which first
//     pasted it keeps; a phone never has one, so the button stopped there;
//   - FYERS asked the server for a renewal FYERS does not offer;
//   - Angel One's MPIN popup opened inside the hidden Settings page;
//   - Kite stopped on the same local copy, or fell onto a bare JSON error page
//     when the box had no API secret.
// This file runs the REAL functions from index.html against a fake page and
// pins: one action per broker and state for the card and the header; Dhan
// renews the server's own token with no local copy; a refusal or a dead token
// opens the paste step with the reason; Kite and FYERS leave in the same tab;
// Angel's popup opens over the Settings page; FYERS' answer is read on return.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

// A top-level declaration, sliced from its first line to the first column-0
// closing brace (no regex over the body).
function fnSource(name) {
  let i = html.indexOf('\nfunction ' + name + '(');
  if (i < 0) i = html.indexOf('\nasync function ' + name + '(');
  assert.ok(i >= 0, name + ' is defined in index.html');
  const j = html.indexOf('\n}', i + 1);
  return html.slice(i + 1, j + 2);
}
function lineSource(prefix) {
  const i = html.indexOf('\n' + prefix);
  assert.ok(i >= 0, prefix + ' is in index.html');
  return html.slice(i + 1, html.indexOf('\n', i + 1));
}

const REAL = ['escapeHtml', 'currentBroker', 'brokerStatusOf', 'brokerLoginFn', 'startBrokerDailyLogin', 'startZerodhaLogin',
  'startUpstoxLogin', 'asSentence', 'brokerWizNote', 'autoRenewDhanTokenNow', 'renewSelectedBrokerToken', 'fyersCallbackUrl',
  'fyersLogin', 'brokerCardAction', 'showBrokerCard', 'tokenStepReason', 'openBrokerTokenStep', 'renewHeaderBrokerToken',
  'renderBrokerWizard', 'brokerWizGo', 'editBrokerCreds', 'showBrokerLoginResult'];

const NAMES = { dhan: 'Dhan', zerodha: 'Zerodha Kite', fyers: 'FYERS', angelone: 'Angel One', upstox: 'Upstox' };

// state: { active, statuses, cfg, replies: { '/broker/renew-token': {...} }, page, search }
function makePage(state) {
  const els = {};
  const log = { api: [], alerts: [], goPage: [], loads: 0, angelModal: 0, timers: [], replaced: null };
  const el = (id) => (els[id] = els[id] || {
    id, innerHTML: '', textContent: '', value: '', disabled: false, style: {},
    _cls: new Set(), scrolled: 0,
    get classList() { const s = this._cls; return { add: c => s.add(c), remove: c => s.delete(c), contains: c => s.has(c), toggle: (c, on) => (on === undefined ? (s.has(c) ? s.delete(c) : s.add(c)) : (on ? s.add(c) : s.delete(c))) }; },
    scrollIntoView() { this.scrolled++; }, focus() {}, appendChild() {},
  });
  el('broker-select').value = state.active;
  el('broker-wizard').style.display = 'none';
  el('page-' + (state.page || 'dash'))._cls.add('active');
  const cardBtn = state.cardButton ? { disabled: false, textContent: 'Renew token' } : null;
  const win = { location: { href: 'https://box.example/' + (state.search || ''), search: state.search || '', pathname: '/' },
    history: { replaceState: (a, b, url) => { log.replaced = url; } } };
  const ctx = {
    console, Math, Date, Number, String, Array, Object, JSON, Set, Map, Promise, URL, URLSearchParams,
    window: win,
    document: { title: 'Stockkar', getElementById: el, querySelector: (sel) => (sel === '#bp-action-btn button' ? cardBtn : null),
      createElement: () => ({ style: {}, className: '', textContent: '', disabled: false }) },
    alert: (m) => log.alerts.push(String(m)),
    setTimeout: (fn) => { log.timers.push(fn); return 0; },
    __state: state, __log: log,
  };
  vm.createContext(ctx);
  const src = [
    'let latestBrokerTokenStatuses = __state.statuses || null;',
    'let serverActiveBroker = __state.active;',
    'let brokerWizStep = 1;',
    'let _brokerWizForce = false;',
    lineSource('let _brokerWizReason'),
    lineSource('let _dhanRenewing'),
    lineSource('const DAILY_LOGIN'),
    'function cfg() { return Object.assign({ broker: __state.active, dhanClient: "", dhanToken: "", brokerClientSecret: "", brokerAngelPassword: "", brokerAngelTotp: "" }, __state.cfg || {}); }',
    'function brokerDisplayName(b) { return ' + JSON.stringify(NAMES) + '[b] || b; }',
    'function apiUrl(e) { return e; }',
    'async function api(endpoint, body) { __log.api.push({ endpoint, body }); const r = (__state.replies || {})[endpoint]; if (r && r.throws) throw new Error(r.throws); return r || { ok: false, error: "no reply scripted" }; }',
    'function goPage(p) { __log.goPage.push(p); document.getElementById("page-" + (__state.page || "dash")).classList.remove("active"); document.getElementById("page-" + p).classList.add("active"); }',
    // the real wizard renders while it is forced open (the pane is not under test)
    'function renderBrokerSection() { document.getElementById("broker-wizard").style.display = _brokerWizForce ? "block" : "none"; if (_brokerWizForce) renderBrokerWizard(); }',
    'function brokerConsole() { return { name: "the broker console" }; }',
    'function extractStaticIpFromBackend() { return "203.0.113.7"; }',
    'function getApiBase() { return ""; }',
    'function brokerSetupUrls() { return []; }',
    'function angelLoginLocked() { return false; }',
    'function saveBrokerCredsFromWizard() { __log.savedCreds = (__log.savedCreds || 0) + 1; }',
    'async function saveFreshDhanTokenNow() {}',
    'async function loadDhanTokenStatus() { __log.loads++; }',
    'function refreshAlgoScheduleStatus() {}',
    'function openAngelTokenModal() { __log.angelModal++; }',
    'async function saveDailyLoginBrokerCredentials() { return true; }',
    ...REAL.map(fnSource),
    'function __peek() { return { force: _brokerWizForce, step: brokerWizStep }; }',
    'function __reason() { return _brokerWizReason ? _brokerWizReason.text : ""; }',
  ].join('\n');
  vm.runInContext(src, ctx, { filename: 'index.html (header broker button)' });
  return { ctx, log, el, cardBtn, win };
}

const tick = () => new Promise(r => setImmediate(r));
// objects made inside the page's realm compared as plain data
const plain = (v) => JSON.parse(JSON.stringify(v));

test('one action for the broker card and the header - the card no longer keeps its own copy', () => {
  const pane = fnSource('renderBrokerPane');
  assert.match(pane, /btn\.onclick = \(\) => \{ const f = brokerCardAction\(b\); if \(f\) f\(\); \};/);
  assert.doesNotMatch(pane, /renewHeaderBrokerToken|saveFreshDhanTokenNow/, 'the card calls the shared action only');
  const header = fnSource('renewHeaderBrokerToken');
  assert.match(header, /brokerCardAction\(b\)/);
  assert.doesNotMatch(header, /renewSelectedBrokerToken\(\)/, 'the header no longer runs the Settings-only renew');
  assert.strictEqual(html.split('\nfunction renewHeaderBrokerToken(').length, 2, 'exactly one header function');
});

test('Dhan on a phone: no local copy of the token, the box renews its own - from any page', async () => {
  const st = { active: 'dhan', page: 'algo', cardButton: true,
    statuses: { dhan: { configured: true, status: 'near-expiry', clientId: '1100' } },
    replies: { '/broker/renew-token': { ok: true } } };
  const { ctx, log, el, cardBtn } = makePage(st);
  assert.strictEqual(ctx.cfg().dhanToken, '', 'the phone holds no token copy');
  el('header-token-renew').textContent = 'Renew Token';
  ctx.renewHeaderBrokerToken();
  assert.deepStrictEqual(log.goPage, ['settings'], 'the card comes up: its answer is shown there');
  assert.ok(el('conn-broker').classList.contains('open'), 'the broker row is opened');
  assert.strictEqual(el('header-token-renew').textContent, 'Renewing...', 'the tap shows it is working');
  assert.strictEqual(el('header-token-renew').disabled, true);
  assert.strictEqual(cardBtn.disabled, true);
  ctx.renewHeaderBrokerToken();                  // a second tap while it runs
  await tick(); await tick();
  assert.deepStrictEqual(plain(log.api), [{ endpoint: '/broker/renew-token', body: { broker: 'dhan' } }], 'one renewal, the server\'s own token');
  assert.strictEqual(log.loads, 1, 'the card and the header redraw from the server');
  assert.strictEqual(el('header-token-renew').disabled, false);
  assert.strictEqual(ctx.__peek().force, false, 'no paste step after a good renewal');
  assert.match(el('settings-msg').innerHTML, /auto-renewed successfully/);
  assert.deepStrictEqual(log.alerts, []);
});

test('Dhan refuses the renewal: the paste step opens with Dhan\'s own words', async () => {
  const st = { active: 'dhan', statuses: { dhan: { configured: true, status: 'near-expiry', clientId: '1100000001' } },
    replies: { '/broker/renew-token': { ok: false, error: 'Dhan token renewal failed: Invalid Token' } } };
  const { ctx, log, el } = makePage(st);
  ctx.renewHeaderBrokerToken();
  await tick(); await tick();
  assert.deepStrictEqual(plain(ctx.__peek()), { force: true, step: 2 }, 'the wizard opens at the credentials step');
  assert.strictEqual(el('broker-wizard').style.display, 'block');
  assert.strictEqual(el('wiz-kicker').textContent, 'STEP 2 OF 3');
  const said = 'Dhan token renewal failed: Invalid Token. Paste a fresh token, then press Continue.';
  assert.strictEqual(el('wiz-1-lead').textContent, said, 'the reason is the step\'s lead line, above the boxes');
  assert.strictEqual(el('wiz-1-lead').style.color, 'var(--yellow)');
  assert.strictEqual(el('dhan-client').value, '1100000001', 'the box\'s client ID is filled in - a phone has no copy');
  assert.ok(el('broker-wizard').scrolled > 0, 'brought into view');
  ctx.renderBrokerSection();                     // the 30-second refresh redraws the card
  assert.strictEqual(el('wiz-1-lead').textContent, said, 'kept through a redraw');
  ctx.brokerWizGo(1);                            // Continue
  assert.strictEqual(ctx.__reason(), '', 'moving on clears it');
  ctx.brokerWizGo(-1);                           // Back
  assert.match(el('wiz-1-lead').textContent, /^Paste the API credentials from your Dhan developer account/);
  assert.strictEqual(el('wiz-1-lead').style.color, '');
  assert.strictEqual(log.loads, 1);
  assert.deepStrictEqual(log.alerts, []);
});

test('Dhan with a dead token: straight to the paste step, nothing sent to Dhan', () => {
  for (const [status, want] of [
    ['expired', 'Your Dhan token has expired. Paste a fresh one, then press Continue.'],
    ['auth-failed', 'Dhan refused the saved token (Invalid Token). Paste a fresh one, then press Continue.'],
    ['renew-failed', 'Your box could not renew the Dhan token. Paste a fresh one, then press Continue.'],
  ]) {
    const st = { active: 'dhan', statuses: { dhan: { configured: true, status, verifyError: 'Invalid Token' } } };
    const { ctx, log, el } = makePage(st);
    ctx.renewHeaderBrokerToken();
    assert.deepStrictEqual(plain(log.api), [], status + ': no renewal attempt');
    assert.deepStrictEqual(plain(ctx.__peek()), { force: true, step: 2 }, status);
    assert.strictEqual(el('wiz-1-lead').textContent, want, status);
    assert.deepStrictEqual(log.goPage, ['settings'], status);
  }
});

test('the paste step never overwrites what is typed, and a plain Edit shows no stale reason', () => {
  const { ctx, el } = makePage({ active: 'dhan', statuses: { dhan: { status: 'expired', clientId: '1100000001' } } });
  el('dhan-client').value = '1199999999';
  ctx.openBrokerTokenStep();
  assert.strictEqual(el('dhan-client').value, '1199999999');
  assert.strictEqual(el('wiz-1-lead').textContent, 'Your Dhan token has expired. Paste a fresh one, then press Continue.');
  ctx.editBrokerCreds();
  assert.strictEqual(ctx.__reason(), '');
  ctx.brokerWizGo(1);                             // past the IP step needs its tick - stays on 1
  assert.doesNotMatch(el('wiz-1-lead').textContent, /expired/);
});

test('the card\'s own button picks the same action as the header, state by state', () => {
  const { ctx } = makePage({ active: 'dhan', statuses: { dhan: { status: 'near-expiry' } } });
  assert.strictEqual(ctx.brokerCardAction('dhan'), ctx.autoRenewDhanTokenNow);
  const p2 = makePage({ active: 'dhan', statuses: { dhan: { status: 'expired' } } });
  assert.strictEqual(p2.ctx.brokerCardAction('dhan'), p2.ctx.openBrokerTokenStep);
  assert.strictEqual(p2.ctx.brokerCardAction('zerodha'), p2.ctx.startZerodhaLogin);
  assert.strictEqual(p2.ctx.brokerCardAction('fyers'), p2.ctx.fyersLogin);
  assert.strictEqual(p2.ctx.brokerCardAction('angelone'), p2.ctx.renewSelectedBrokerToken);
});

test('the box does not answer: said out loud, not a paste step', async () => {
  const st = { active: 'dhan', statuses: { dhan: { status: 'near-expiry' } },
    replies: { '/broker/renew-token': { throws: 'Failed to fetch' } } };
  const { ctx, log, el } = makePage(st);
  el('header-token-renew').textContent = 'Renew Token';
  ctx.renewHeaderBrokerToken();
  await tick(); await tick();
  assert.strictEqual(ctx.__peek().force, false);
  assert.strictEqual(el('header-token-renew').textContent, 'Renew Token', 'never left stuck on "Renewing..."');
  assert.strictEqual(el('header-token-renew').disabled, false);
  assert.strictEqual(log.alerts.length, 1);
  assert.match(log.alerts[0], /Could not renew the Dhan token: Failed to fetch/);
});

test('Kite on a phone: the box holds the key and secret, the login goes - in this tab', async () => {
  const st = { active: 'zerodha', statuses: { zerodha: { configured: false, credentialsConfigured: true, canLoginRenew: true, clientId: 'kitekey' } } };
  const { ctx, log, win } = makePage(st);
  assert.strictEqual(ctx.cfg().dhanClient, '', 'the phone\'s shared field is empty');
  ctx.renewHeaderBrokerToken();
  await tick();
  assert.strictEqual(win.location.href, '/broker/zerodha/login');
  assert.deepStrictEqual(log.goPage, [], 'nothing to show first: the page leaves for Kite');
  assert.deepStrictEqual(log.alerts, []);
});

test('Kite with no API secret on the box: asks for it, never the bare error page', async () => {
  const st = { active: 'zerodha', statuses: { zerodha: { configured: false, canLoginRenew: false, clientId: 'kitekey' } } };
  const { ctx, el, win } = makePage(st);
  ctx.renewHeaderBrokerToken();
  await tick();
  assert.strictEqual(win.location.href, 'https://box.example/', 'stayed in the app');
  assert.deepStrictEqual(plain(ctx.__peek()), { force: true, step: 2 });
  assert.match(el('wiz-1-lead').textContent, /^Zerodha Kite needs its API key and API secret saved on your box/);
  assert.strictEqual(el('dhan-client').value, 'kitekey', 'the API key the box holds is filled in');
  // the Running page's Kite button while the card shows another broker: said, not opened
  const other = makePage({ active: 'dhan', statuses: { zerodha: { canLoginRenew: false, clientId: 'kitekey' } } });
  other.ctx.startZerodhaLogin();
  await tick();
  assert.strictEqual(other.ctx.__peek().force, false, 'the Dhan card is not turned into a Kite form');
  assert.strictEqual(other.log.alerts.length, 1);
  assert.match(other.log.alerts[0], /Zerodha Kite needs its API key and API secret/);
});

test('FYERS: the header runs the real FYERS login, in this tab (no pop-up for a phone to refuse)', async () => {
  const st = { active: 'fyers', statuses: { fyers: { status: 'expired', credentialsConfigured: true } },
    replies: { '/fyers/login-url': { ok: true, url: 'https://fyers.example/generate-authcode?x=1' } } };
  const { ctx, log, win } = makePage(st);
  ctx.renewHeaderBrokerToken();
  await tick(); await tick();
  assert.deepStrictEqual(log.api.map(a => a.endpoint), ['/fyers/login-url'], 'no "renewal" FYERS does not offer');
  assert.strictEqual(log.api[0].body.redirectUri, 'https://box.example/broker/fyers/callback');
  assert.strictEqual(win.location.href, 'https://fyers.example/generate-authcode?x=1');
  assert.doesNotMatch(fnSource('fyersLogin'), /window\.open\(/);
});

test('FYERS setup missing on the box: the server\'s words at the credentials step', async () => {
  const st = { active: 'fyers', statuses: { fyers: { status: 'expired' } },
    replies: { '/fyers/login-url': { ok: false, error: 'Enter your FYERS App ID and Secret ID once (from myapi.fyers.in).' } } };
  const { ctx, el, win } = makePage(st);
  ctx.renewHeaderBrokerToken();
  await tick(); await tick();
  assert.strictEqual(win.location.href, 'https://box.example/');
  assert.deepStrictEqual(plain(ctx.__peek()), { force: true, step: 2 });
  assert.strictEqual(el('wiz-1-lead').textContent, 'Enter your FYERS App ID and Secret ID once (from myapi.fyers.in).');
});

test('Angel One: the MPIN popup opens over the Settings page, not inside a hidden one', () => {
  const st = { active: 'angelone', page: 'running', statuses: { angelone: { status: 'needs-login', credentialsConfigured: true } } };
  const { ctx, log, el } = makePage(st);
  ctx.renewHeaderBrokerToken();
  assert.deepStrictEqual(log.goPage, ['settings']);
  assert.ok(el('page-settings').classList.contains('active'), 'the popup\'s page is the one showing');
  assert.strictEqual(log.angelModal, 1);
  const modalAt = html.indexOf('id="angel-token-modal"');
  assert.ok(modalAt > html.indexOf('id="page-settings"') && modalAt < html.indexOf('id="page-screener"'),
    'the popup lives in the Settings page - which is why the card is brought up first');
});

test('Upstox: still the plain "coming soon" note', () => {
  const { ctx, log } = makePage({ active: 'upstox', statuses: {} });
  ctx.renewHeaderBrokerToken();
  assert.strictEqual(log.alerts.length, 1);
  assert.match(log.alerts[0], /Upstox is coming soon/);
});

test('back from the broker\'s login: a failure is said where the user lands', () => {
  // The FIRST handler on the page (called at load) reads ?fyers_login / ?zerodha_login
  // and cleans the address, so it is the one that must say a failure out loud:
  // the boxes it writes to are in the old Settings block, never shown.
  const run = (search) => {
    const p = makePage({ active: 'fyers', search });
    vm.runInContext('showBrokerLoginResult();', p.ctx);
    p.log.timers.forEach(fn => fn());
    return p;
  };
  const ok = run('?fyers_login=success');
  assert.match(ok.el('fyers-status').innerHTML, /FYERS connected/);
  assert.strictEqual(ok.log.replaced, '/', 'the address is cleaned');
  assert.deepStrictEqual(ok.log.alerts, [], 'success needs no dialog: the chip turns green');

  const kite = run('?zerodha_login=failed&message=' + encodeURIComponent('User cancelled the login'));
  assert.deepStrictEqual(kite.log.alerts, ['Zerodha login did not finish: User cancelled the login']);
  const fyers = run('?fyers_login=failed&message=' + encodeURIComponent('invalid app id'));
  assert.deepStrictEqual(fyers.log.alerts, ['FYERS login did not finish: invalid app id']);

  const none = run('');
  assert.strictEqual(none.log.replaced, null, 'an ordinary page load is untouched');
  assert.deepStrictEqual(none.log.alerts, []);
  const first = html.indexOf('\nshowBrokerLoginResult();');
  assert.ok(first > 0 && first < html.indexOf('(function showBrokerLoginResult() {'), 'this handler runs before the later one');
});
