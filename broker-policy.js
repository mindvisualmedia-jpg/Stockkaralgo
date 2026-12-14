/**
 * Single-active-broker policy — pure decisions, no I/O.
 *
 * The product rule: one broker at a time. New ENTRIES may only go to the
 * active broker; every other configured broker is "finishing" - its open
 * positions keep their stop-losses, targets and exit management until they
 * close, but it gets no new positions. Running brokers side by side is the
 * 'multibroker' licence add-on.
 *
 * Enforcement lives at the entry choke point only (placeBrokerSuperOrder,
 * beside the licence gate). NOTHING here is consulted by protection,
 * modification, exit, token-renewal or login paths - a policy bug must never
 * strand a live position.
 */
'use strict';

/**
 * May a NEW entry go to `orderBroker`?
 *
 * Fail-open by design, mirroring the licence gate: no active broker recorded
 * (fresh install, unreadable file) means no enforcement, because blocking the
 * ONLY broker a customer has over our own bookkeeping is the one outcome this
 * feature must never produce.
 */
function entryAllowed({ orderBroker, activeBroker, multiBroker, enforce }) {
  if (enforce === false) return true;          // env escape hatch
  if (multiBroker) return true;                // paid add-on: no limit
  if (!activeBroker) return true;              // nothing recorded: fail open
  return String(orderBroker || 'dhan').toLowerCase() === String(activeBroker).toLowerCase();
}

/**
 * First-run migration: which broker is "the one they actually use"?
 *
 * Called once, when an updated box has configured brokers but no recorded
 * choice. The most recent token activity wins - daily-login brokers are
 * re-authenticated every trading morning, so the broker being logged into is
 * the broker being traded. Explicit user switches overwrite this forever.
 *
 * @param candidates [{ broker, configured, lastAuthAt }]
 * @returns broker id or null (nothing configured = nothing to enforce)
 */
function deriveActiveBroker(candidates) {
  const rows = (Array.isArray(candidates) ? candidates : [])
    .filter(c => c && c.configured && c.broker)
    .map(c => ({ broker: String(c.broker).toLowerCase(), at: Date.parse(c.lastAuthAt || '') || 0 }))
    .sort((a, b) => b.at - a.at);
  return rows.length ? rows[0].broker : null;
}

/**
 * #14 — Zerodha entry instrument gate (pure; caller supplies the facts).
 *
 * Kite appends the NSE series to non-EQ tradingsymbols ("IWEL-BE",
 * "KALAHRIDHAAN-ST"), so a plain screener symbol sent to Kite for a non-EQ
 * scrip either errors ("instrument not found") or "maps" to nothing. The
 * selection-time SME/T2T skip is fail-open (empty series cache skips
 * nothing), so placement needs its own gate. Policy, matching Dhan:
 *   - SME series (SM/ST/NS/NT): REFUSED — lot-traded, thin, circuit-prone.
 *   - T2T series (BE/BZ/BT/T): REFUSED — same-day protective SELL is
 *     RMS-rejected, which strands a naked CNC position.
 *   - any other non-EQ series: REFUSED, naming the real Kite symbol — we
 *     only trade EQ-series equities on Zerodha.
 *   - unknown to the NSE scrip master (when the master IS loaded): REFUSED
 *     (delisted/renamed — Kite would reject it cryptically anyway).
 * Fail-open (returns ''): BSE, already-suffixed symbols (broker-sourced, e.g.
 * adopted holdings), EQ series, or no scrip-master data at all. ENTRIES ONLY:
 * protection/exit paths must never consult this — a held position gets
 * managed whatever its series.
 *
 * @returns '' when the entry may proceed, else the human-readable refusal.
 */
function zerodhaInstrumentGate({ symbol, exchange, series, lot, nseKnown }) {
  const s = String(symbol || '').replace(/^(NSE|BSE):/i, '').replace(/\s/g, '').toUpperCase();
  if (!s) return 'Missing symbol';
  if (String(exchange || 'NSE').toUpperCase() !== 'NSE') return '';   // BSE: fail open
  if (s.includes('-')) return '';                 // already a Kite-suffixed symbol (broker-sourced)
  const ser = String(series || '').toUpperCase();
  const lotN = Math.floor(Number(lot || 0));
  if (ser === 'EQ') return '';
  if (['SM', 'ST', 'NS', 'NT'].includes(ser)) {
    return s + ' is an SME scrip (series ' + ser + ')'
      + (lotN > 1 ? ' that trades only in lots of ' + lotN : ' that trades only in whole lots')
      + ' — Stockkar skips SME stocks.';
  }
  if (['BE', 'BZ', 'BT', 'T'].includes(ser)) {
    return s + ' is a T2T scrip (series ' + ser + ') — its same-day protective SELL would be RMS-rejected, leaving the position naked. Skipped.';
  }
  if (ser) return s + ' trades as ' + s + '-' + ser + ' on Kite (series ' + ser + ', not a normal EQ equity) — Stockkar trades only EQ-series stocks on Zerodha.';
  if (nseKnown === false) return s + ' is not in the NSE scrip master — delisted, renamed, or not an NSE equity. Entry refused before the broker rejects it cryptically.';
  return '';                                       // no data: fail open, like selection
}

/**
 * Liveness-probe failure classification (2026-08-11 regression).
 *
 * "Connected = proven probe" shipped with one flaw: ANY probe error was
 * recorded as proof the broker REFUSED the credentials, so the card went red
 * with "Broker rejected the credentials". A rate limit, a 15s timeout or a
 * transient 5xx — none of which say anything about the token — produced the
 * same verdict as a real 401. Users saw "Not connected" on a correct Dhan
 * token and re-saved it repeatedly (what actually fixed it was the 5-minute
 * re-probe throttle expiring).
 *
 * The rule now: a probe may only turn the badge RED when it PROVES a
 * credential problem. Everything else leaves the previous verdict alone and
 * is retried soon.
 *
 * 'auth'      the broker refused these credentials (or refused this box's IP)
 *             — persistent, actionable, red is correct.
 * 'transient' could not complete the call — says nothing about the token.
 *
 * Unknown wording is treated as TRANSIENT (never claim rejection without
 * proof), but persistent failure is itself evidence: probeMarksAuthFailure
 * escalates to red after PROBE_FAIL_STREAK_RED consecutive failures of any
 * kind, so a genuine problem we cannot parse still surfaces within minutes.
 */
const PROBE_FAIL_STREAK_RED = 3;

function probeFailureKind(errText) {
  const t = String(errText || '').toLowerCase();
  if (!t) return 'transient';
  // Transient FIRST: "HTTP 429 ..." and "timeout ..." must never be read as
  // auth just because some other word matches later.
  // Dhan's documented codes decide before any generic HTTP-status guess:
  // DH-904 rate limit, DH-908 internal, DH-909 network are transient;
  // DH-901 invalid authentication and DH-902 invalid access are auth.
  if (/dh-?90[489]|rate_limit/.test(t)) return 'transient';
  if (/dh-?90[12]|invalid_authentication|invalid[_\s]*access\b/.test(t)) return 'auth';
  if (/\b(429|500|502|503|504)\b|too\s*many\s*request|rate\s*limit|breaching\s*rate/.test(t)) return 'transient';
  if (/timeout|timed\s*out|etimedout|esockettimedout|socket\s*hang\s*up|econnreset|econnrefused|econnaborted|enotfound|eai_again|getaddrinfo|network|dns/.test(t)) return 'transient';
  if (/\b(401|403)\b|unauthor|forbidden|access\s*denied/.test(t)) return 'auth';
  if (/invalid\s*(access\s*)?token|token\s*(is\s*)?(invalid|expired)|expired\s*token|session\s*(has\s*)?expired/.test(t)) return 'auth';
  // Dhan's expired-token wording, verbatim: "Client ID or user generated
  // access token is invalid or expired." (arrives as HTTP 400, not 401.)
  if (/access\s*token\s*is\s*(invalid|expired)|invalid\s*or\s*expired/.test(t)) return 'auth';
  if (/invalid\s*(api\s*key|apikey|client|credential)|bad\s*credential|incorrect\s*(api\s*key|credential)/.test(t)) return 'auth';
  // Dhan "Invalid IP": this box's egress IP is not whitelisted. Persistent and
  // actionable (whitelist it), so RED is the honest answer.
  if (/invalid\s*ip|ip\s*not\s*(allow|whitelist)|not\s*whitelist/.test(t)) return 'auth';
  return 'transient';
}

/** Should this failed probe turn the badge red? */
function probeMarksAuthFailure(errText, consecutiveFailures) {
  if (probeFailureKind(errText) === 'auth') return true;
  return Number(consecutiveFailures || 0) >= PROBE_FAIL_STREAK_RED;
}

/**
 * READ SANITY (2026-08-13 FYERS incident).
 *
 * If NONE of the protection ids we know about appear in the list we just
 * fetched, the likely fault is the READ — a response-shape change, an id-field
 * mismatch, a glitch — not N simultaneous broker cancellations. Acting on such a
 * read flags every healthy position at once and, worse, lets a re-arm CANCEL
 * live protection before replacing it.
 *
 * This exact condition was detected and logged on 2026-08-13:
 *   "SANITY: 0/8 known GTT ids in the fetched list — restores SKIPPED"
 * ...by the LEGACY restore pass, while the engine — which the cutover had made
 * the writer — walked straight past it and cancelled four positions' stops. The
 * guard was never the problem; its absence on the new write path was.
 *
 * Deliberate trade-off: with a single open row whose protection genuinely was
 * cancelled, this is indistinguishable from a broken read, so the flag is
 * suppressed. That costs a delayed alarm (the morning naked-holdings audit
 * still catches it); the opposite default costs live stops.
 */
/**
 * MTF (Margin Trading Facility) support, per broker. ONE table, read by BOTH
 * the wizard (to grey the pill) and the server (to refuse the order) - the
 * server exposes it, the client never keeps its own copy. Two copies of a
 * capability fact is exactly the drift class that produced this defect.
 *
 * Audit 2026-08-17 found the wizard offered MTF for every broker while:
 *   - Dhan / Zerodha: genuine MTF (per-scrip approved lists)
 *   - FYERS: the entry hard-coded productType 'CNC' - MTF was SILENTLY placed
 *     as CNC. The customer believed they were leveraged and paid full cash.
 *   - Angel One: productType from segment mapped anything but INTRADAY to
 *     DELIVERY - the same silent downgrade.
 * A silent downgrade is a misrepresentation of what was bought. The rule now:
 * an MTF order to a broker that does not offer it is REFUSED with a reason,
 * never converted.
 */
const MTF_SUPPORT = Object.freeze({
  dhan: true,
  zerodha: true,
  fyers: false,      // no MTF product on FYERS API v3 order placement
  angelone: false,   // SmartAPI product types: DELIVERY / INTRADAY / MARGIN / BO / CO - no MTF
  upstox: false,
});
function brokerSupportsMtf(brokerId) {
  return MTF_SUPPORT[String(brokerId || 'dhan').toLowerCase()] === true;
}
/** Entry-time gate. Returns '' (allowed) or a human reason (refused). */
function mtfEntryBlock({ broker, segment }) {
  if (String(segment || 'CNC').toUpperCase() !== 'MTF') return '';
  const b = String(broker || 'dhan').toLowerCase();
  if (brokerSupportsMtf(b)) return '';
  return 'MTF is not offered on ' + b.toUpperCase() + '. This algo is set to MTF, so the entry was NOT placed '
    + '(it will not be quietly placed as CNC either). Edit the algo and choose CNC, or run it on Dhan / Zerodha.';
}

// ALGOS FOLLOW THE ACTIVE BROKER (2026-12-14). A customer switched Zerodha ->
// Dhan; the header said "Dhan: active" but his algo kept failing "Zerodha
// token expired". Each algo kept the broker it was saved with, a switch moved
// none of them, and with one active broker an algo on any other broker can
// never take an entry - it was dead. A NEW algo even took the page's broker
// picker, which a tab opened before the switch still had on Zerodha.
// Brokers whose live algos run (the page offers algos on these four only).
const ALGO_BROKERS = Object.freeze(['dhan', 'zerodha', 'angelone', 'fyers']);

// The broker a new or edited algo is saved on. One-broker mode: the active
// broker, whatever the page sent. Otherwise (multibroker add-on, the env
// escape hatch, nothing recorded) the page's choice, as before.
function newAlgoBroker({ requested, activeBroker, multiBroker, enforce }) {
  const req = String(requested || 'dhan').toLowerCase();
  if (enforce === false || multiBroker || !activeBroker) return req;
  const a = String(activeBroker).toLowerCase();
  return ALGO_BROKERS.includes(a) ? a : req;
}

/**
 * Should a saved algo move onto the active broker now?
 *  { move: true, to }                     - yes
 *  { move: false, reason: 'free' }        - every broker takes entries (or none recorded)
 *  { move: false, reason: 'same' }        - already there
 *  { move: false, to, reason: 'unsupported' } - the active broker runs no algos
 *  { move: false, to, reason: 'open', open } - still holds positions on its broker;
 *    it moves once they close (its "already held" and re-entry checks are per
 *    broker, so moving early could buy the same stock twice)
 *  { move: false, to, reason: 'mtf' }     - set to MTF, which `to` does not offer
 * openRows may be a number or a function (called only when it matters - it
 * reads the order log).
 */
function algoBrokerFollow({ algoBroker, activeBroker, multiBroker, enforce, segment, openRows }) {
  if (enforce === false || multiBroker || !activeBroker) return { move: false, reason: 'free' };
  const from = String(algoBroker || 'dhan').toLowerCase();
  const to = String(activeBroker).toLowerCase();
  if (from === to) return { move: false, reason: 'same' };
  if (!ALGO_BROKERS.includes(to)) return { move: false, to, reason: 'unsupported' };
  const open = Number(typeof openRows === 'function' ? openRows() : openRows) || 0;
  if (open > 0) return { move: false, to, reason: 'open', open };
  if (mtfEntryBlock({ broker: to, segment })) return { move: false, to, reason: 'mtf' };
  return { move: true, to };
}

function readLooksBroken(knownIds, seenIds, opts) {
  const known = [...new Set((knownIds || []).filter(Boolean).map(String))];
  if (!known.length) return false;                      // nothing known -> nothing to doubt
  const seen = seenIds instanceof Set ? seenIds : new Set((seenIds || []).map(String));
  if (known.some(id => seen.has(id))) return false;     // any match -> the reader works
  // 0/N known. Two ESCAPE HATCHES (GFLLIMITED, 2026-08-21): the gate held
  // "flags and re-arms SKIPPED" for FOUR DAYS on a box where every tracked
  // bracket was genuinely gone - a naked +13% position went unhealed because
  // the fail-safe could not tell "broken read" from "everything really died".
  const o = opts || {};
  // PERSISTENCE is the only escape - deliberately NOT "list has items":
  // the 2026-08-13 incident was a wrong-key PARSE, and a parse regression
  // could fabricate a plausible list of strangers; trusting items on sight
  // would hand that bug an instant mass re-arm. Instead the gate holds for
  // 3 consecutive suspect passes (~6-8 min): a transient glitch never lives
  // that long, a genuine all-brackets-gone state waits minutes instead of
  // the 4 days GFLLIMITED waited, and a real regression gets a loud alert
  // plus an 8-minute shield instead of silent trust either way.
  //
  // EMPTY LIST IS DIFFERENT (2026-09-09, twelve duplicate brackets on one Dhan
  // box). Empty + N known ids is exactly the Dhan finding #5 shape - the list
  // returns NOTHING for an account with active Forevers - and a 3-pass release
  // (~6 min) plus the engine's 12-minute grace declared every position
  // UNPROTECTED and re-armed a full bracket BESIDE the standing one, on every
  // symbol at once (2-3 live triggers per stock at the next reconciliation).
  // An outage that long is ordinary; "every bracket on the account is gone"
  // with an empty list is not. Empty needs ~60 minutes of persistence (30
  // passes); a list WITH items keeps the 3-pass release (GFLLIMITED).
  const release = o.listNonEmpty ? 3 : 30;
  if (Number(o.consecutiveSuspects) >= release) return false;
  return true;
}

/**
 * The broker refusing calls (rate limit) says NOTHING about the order — and
 * retrying into it keeps the window hot. On 2026-08-13 four FYERS rows re-armed
 * every cycle; the cancels landed, the re-places hit "Request limit reached",
 * and the retries themselves sustained the limit while ARIS sat naked with its
 * 3-attempt budget spent on throttles rather than on real failures.
 */
function isRateLimitError(text) {
  const t = String(text || '').toLowerCase();
  return /request\s*limit\s*reached|rate\s*limit|too\s*many\s*request|breaching\s*rate|\b429\b/.test(t);
}

/**
 * NEVER OPEN A POSITION YOU CANNOT PROTECT (2026-08-13, SOUTHWEST).
 *
 * At 14:29 a FYERS entry filled and its GTT was refused — "Request limit
 * reached" — leaving stock held with no stop. The broker had already told us
 * minutes earlier that it was refusing protective writes; we placed the buy
 * anyway, because entry placement never consulted that fact.
 *
 * An entry and its stop are one decision. If the stop cannot be placed, the
 * entry is not a good trade with a missing accessory — it is a different,
 * worse trade that nobody chose. So a broker that is currently refusing
 * protective orders blocks NEW entries; exits, protection and management are
 * untouched, exactly like the licence and one-broker gates.
 *
 * Caller supplies the facts (both are epoch ms, 0 = not blocked).
 */
function entryProtectionBlock({ throttledUntil, capacityBlockedUntil, now }) {
  const n = Number(now || 0);
  if (Number(capacityBlockedUntil || 0) > n) {
    return 'the broker refused a protective order because its GTT/trigger book is full. '
      + 'New entries are paused until slots are freed — cancel unused GTTs at the broker, '
      + 'then entries resume automatically. Open positions stay fully managed.';
  }
  if (Number(throttledUntil || 0) > n) {
    return 'the broker is rate-limiting API calls right now, so a stop-loss cannot be placed. '
      + 'This entry was skipped rather than opening a position with no protection — '
      + 'it will be reconsidered on the next scan.';
  }
  return null;
}

// ---- Corporate action: a REBASED price (split / bonus / consolidation) -------
// Two independent signals must agree, each alone has an innocent explanation:
//   - holdings qty moved to a clean integer multiple (or divisor) of the row's
//     qty  (alone: the user topped up / trimmed by hand)
//   - the market price moved to the INVERSE of that same ratio, within
//     tolerance (alone: a crash or a spike)
// Together they are a rebase, not a market event. Without this the engine read
// a 1:5 split as "price crashed through the stop" and the re-arm path's breach
// logic would SELL at market (2026-08-21 audit). Pure: fixtures in
// broker-policy.test.js. Ratios 2..20 and their inverses; 15% price tolerance
// (prices also move on the day).
function detectRebase({ rowQty, heldQty, entryPrice, ltp, tolerance }) {
  const q = Number(rowQty || 0), h = Number(heldQty || 0), e = Number(entryPrice || 0), l = Number(ltp || 0);
  if (!(q > 0 && h > 0 && e > 0 && l > 0) || h === q) return { rebased: false };
  const tol = tolerance === undefined ? 0.15 : Number(tolerance);
  const candidates = [];
  for (let r = 2; r <= 20; r++) { candidates.push(r); candidates.push(1 / r); }
  for (const r of candidates) {
    const qtyRatio = h / q;
    if (Math.abs(qtyRatio - r) > 1e-9) continue;                 // exact integer multiple/divisor
    const expectedPx = e / r;                                    // split x5 -> price /5
    if (Math.abs(l - expectedPx) <= expectedPx * tol) return { rebased: true, ratio: r, qtyRatio, priceRatio: l / e };
  }
  return { rebased: false };
}

/**
 * STOP-MODIFY BUDGET (2026-09-10 audit). The engine asks for a stop modify
 * every pass a standing condition holds (post-T1 cost move, drift re-assert,
 * trail), and rule 4 forgets an unconfirmed modify after three minutes - so a
 * modify the broker accepts but never shows (or refuses every time) was sent
 * again every 2-4 minutes all day, with an alert each time, and the row never
 * ticked. The executor spends at most `max` modifies per row per `windowMs`;
 * the rest are refused with a reason written to the row. Pure: the log is the
 * row's own timestamp list.
 */
function modifyBudget(log, now, opts) {
  const o = opts || {};
  const max = Number(o.max) > 0 ? Number(o.max) : 4;
  const windowMs = Number(o.windowMs) > 0 ? Number(o.windowMs) : 60 * 60 * 1000;
  const t = Number(now) || Date.now();
  const recent = (Array.isArray(log) ? log : []).map(Number).filter(x => Number.isFinite(x) && x > 0 && t - x < windowMs && x <= t);
  const allowed = recent.length < max;
  return { allowed, count: recent.length, max, next: allowed ? [...recent, t].slice(-10) : recent.slice(-10) };
}

/**
 * A credential as an HTTP header value (2026-09-10). A customer box crash-looped
 * 650 times because its saved Dhan client id carried a character headers do
 * not allow (a pasted newline, a zero-width space): Node throws
 * ERR_INVALID_CHAR synchronously from https.request, before any callback
 * exists to catch it. Keep printable ASCII only, trimmed.
 */
// Digits from other scripts are TRANSLATED, never dropped (2026-09-11): a phone
// keyboard set to Marathi / Hindi / Gujarati types Devanagari digits that look
// exactly like 0-9. Dropping them would turn a correctly typed client id into
// an empty one - and every order would then go out without a client id.
const DIGIT_ZEROS = [0x0660, 0x06F0, 0x0966, 0x09E6, 0x0A66, 0x0AE6, 0x0B66, 0x0BE6, 0x0C66, 0x0CE6, 0x0D66, 0x0E50, 0x0ED0, 0xFF10];
function foldDigits(str) {
  return String(str).replace(/\p{Nd}/gu, (ch) => {
    const code = ch.codePointAt(0);
    if (code >= 0x30 && code <= 0x39) return ch;
    const zero = DIGIT_ZEROS.find(z => code >= z && code <= z + 9);
    return zero === undefined ? ch : String(code - zero);
  });
}
function cleanHeaderValue(v) {
  return foldDigits(String(v == null ? '' : v).normalize('NFKC')).replace(/[^\x20-\x7e]/g, '').trim();
}

// ---- WHY a broker cannot be read (2026-09-12) -------------------------------
// "Cannot read your ANGELONE account: gtt rules: Invalid Token" told the owner
// what broke and nothing about what to do. Nearly every blind broker is the
// same one fact underneath: TODAY'S TOKEN WAS NOT RENEWED - the auto-renewal
// failed, or this broker needs a daily login nobody did. The token record
// already holds that fact (lastRenewalDate, lastRenewalError, status,
// canAutoRenew); this turns it into the two sentences an owner can act on.
// Pure: the caller reads the store and supplies today's IST date key, plus
// the token's own day (tokenDay) for the brokers whose daily LOGIN - not a
// renewal job - is what refreshes them.
const RENEW_ACTION = {
  dhan: 'Generate a fresh token at Dhan and save it in Settings → Brokers.',
  angelone: 'Open Settings → Brokers and do the Angel One login again (PIN + today’s TOTP).',
  zerodha: 'Open Settings → Brokers and tap Renew Zerodha Token (available after 6:00 AM IST).',
  fyers: 'Open Settings → Brokers and tap Login to FYERS — it is one click.',
  upstox: 'Open Settings → Brokers and tap Connect Upstox.',
};

/**
 * @param {string} brokerId  dhan | zerodha | fyers | angelone | upstox
 * @param {object} status    getBrokerTokenStatus(brokerId)
 * @param {object} opts      { todayKey: 'YYYY-MM-DD' (IST), tokenDay: same for the saved token }
 * @returns {{why: string, action: string}}  why '' = the token itself looks fine
 */
function renewalReason(brokerId, status, opts = {}) {
  const b = String(brokerId || '').toLowerCase();
  const NAME = b.toUpperCase();
  const s = status || {};
  const todayKey = String(opts.todayKey || '');
  const tokenDay = String(opts.tokenDay || '');
  const action = RENEW_ACTION[b] || 'Reconnect this broker in Settings → Brokers.';
  const err = s.lastRenewalError ? String(s.lastRenewalError).slice(0, 160) : '';
  const at = s.renewalTimeIst ? ' at ' + s.renewalTimeIst + ' IST' : '';
  // A manual-login broker never writes lastRenewalDate, so the token's own day
  // is what proves it was refreshed today.
  const lastDay = String(s.lastRenewalDate || '') || tokenDay;
  const freshToday = !!todayKey && (String(s.lastRenewalDate || '') === todayKey || tokenDay === todayKey);
  const last = lastDay ? ' Last renewed: ' + lastDay + '.' : '';

  if (s.configured === false) {
    return { action, why: s.credentialsConfigured
      ? 'your ' + NAME + ' login is saved, but today’s token was never generated.'
      : 'no ' + NAME + ' login is saved on this box.' };
  }
  if (err && !freshToday) {
    return { action, why: 'the automatic ' + NAME + ' renewal' + at + ' FAILED today — the broker answered: ' + err + '.' + last };
  }
  if (s.status === 'expired') {
    return { action, why: 'your ' + NAME + ' token has EXPIRED and was not renewed today'
      + (s.canAutoRenew ? ' (the automatic renewal runs' + at + ')' : '') + '.' + last };
  }
  if (s.status === 'auth-failed') {
    return { action, why: 'the broker REJECTED the saved ' + NAME + ' token'
      + (s.verifyError ? ' — it answered: ' + String(s.verifyError).slice(0, 160) : '') + '.' + last };
  }
  if (err) return { action, why: 'the last ' + NAME + ' renewal failed — the broker answered: ' + err + '.' + last };
  if (todayKey && !freshToday) {
    return { action, why: 'your ' + NAME + ' token has not been renewed today'
      + (s.canAutoRenew ? ' (the automatic renewal runs' + at + ')' : ' — this broker needs a fresh login every day') + '.' + last };
  }
  return { why: '', action: '' };   // renewed today and not rejected: the read failed for some other reason
}

module.exports = { renewalReason, cleanHeaderValue, foldDigits, modifyBudget, entryAllowed, deriveActiveBroker, zerodhaInstrumentGate, probeFailureKind, probeMarksAuthFailure, PROBE_FAIL_STREAK_RED, readLooksBroken, isRateLimitError, entryProtectionBlock, MTF_SUPPORT, brokerSupportsMtf, mtfEntryBlock, detectRebase, ALGO_BROKERS, newAlgoBroker, algoBrokerFollow };
