'use strict';
// savedfilter-cards.js - Stocklab's December 2026 cards, for savedfilter-query.js.
//
// WHY THIS EXISTS (2026-12-24). Between 17 November and 23 December the site added 35 company
// figures, 7 technical cards, the "Play With Volume" cards, and extra ways to check ROE, ROCE,
// Debt Ratio and RSI. Every condition of theirs travels as one small token:
//   fund=opm:ttm:level:20::      Operating Margin, last 12 months, 20 or more
//   tech=rs_3m:held:2:10         Strength vs Nifty over 3 months, top level, held 10 sessions
//   vol=vt:first:3:10::dl        3x normal volume in the last 10 sessions, on normal delivery
// This is the site's own way of building them (fundState.mjs, techState.mjs and volState.mjs at
// b1b6579), less everything that only draws a card. The tables are the site's as well:
// savedfilter.oracle.test.js holds them to the pinned copy, and scripts/savedfilter-site-oracle.js
// reads the site again.
//
// A level on a card ("Best", "Lower") is a pair of numbers the server can move, so the caller
// passes what the API answered tonight:
//   night = { fundamentals: { guide, stats, metrics, pro }, technical: { metrics } }
// Without it the built-in pairs apply, as on the site. A figure with no good or bad side has no
// built-in pair (its levels are the market's own, new every night); savedFilterGaps() names it,
// because a condition that cannot be built must stop the screen, never quietly leave it wider.

const obj = (v) => (v && typeof v === 'object' ? v : {});
const list = (v) => (Array.isArray(v) ? v : []);
const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const level = (v) => (v === 0 || v === 1 || v === 2 ? v : null);      // 0, 1, 2 = left to right on the scale

// ---- company figures (fundRegistry.mjs) ---------------------------------------
// How a figure can be checked: the API's period, and level = that figure, every = each of the
// last n years, fixed = a whole condition of its own (no level), flag = yes or no.
const FUND_WAYS = {
  fy: { period: 'fy', mode: 'level' },
  ttm: { period: 'ttm', mode: 'level' },
  q: { period: 'q', mode: 'level' },
  c3: { period: 'cagr3', mode: 'level' },
  y3: { period: '3y', mode: 'level' },
  now: { period: 'now', mode: 'level' },
  e3: { period: 'fy', mode: 'every', n: 3 },
  e5: { period: 'fy', mode: 'every', n: 5 },
  a3: { period: 'avg3', mode: 'level' },
  a5: { period: 'avg5', mode: 'level' },
  down2: { period: 'fy', mode: 'fixed', fixed: { way: 'down', n: 2 } },
  chg0: { period: 'ttm', mode: 'fixed', fixed: { way: 'chg', min: 0 } },
  flag_ttm: { period: 'ttm', mode: 'flag' },
  flag_q: { period: 'q', mode: 'flag' },
  flag_fy: { period: 'fy', mode: 'flag' },
};
// kind: high = more is better, low = less is better, none = no good side, flag = yes / no.
// side: which way an own number runs on a figure with no good side, unless the user turned it.
const figure = (name, id, kind, ways, t1, t2, side) => ({ name, id, kind, t1, t2, side, ways: ways.split(' ').filter(Boolean) });
const FUND_FIGURES = [
  figure('Operating Margin', 'opm', 'high', 'ttm fy q e3 chg0', 10, 20),
  figure('Net Margin', 'npm', 'high', 'ttm fy q e3', 5, 10),
  figure('ROA', 'roa', 'high', 'fy e3 e5', 5, 10),
  figure('Sales Growth', 'sales_growth', 'high', 'ttm q fy c3', 5, 15),
  figure('Profit Growth', 'profit_growth', 'high', 'ttm q fy c3', 5, 15),
  figure('EPS Growth', 'eps_growth', 'high', 'ttm q fy c3', 5, 15),
  figure('Loss to Profit', 'loss_to_profit', 'flag', 'flag_ttm flag_q'),
  figure('Net Debt to EBITDA', 'net_debt_ebitda', 'low', 'ttm', 1, 3),
  figure('Interest Cover', 'interest_cover', 'high', 'ttm', 2, 5),
  figure('More Cash than Debt', 'net_cash', 'flag', 'flag_fy'),
  figure('Net Debt', 'net_debt', 'none', 'fy down2'),
  figure('Cash from Operations to Profit', 'cfo_pat', 'high', 'y3 fy', 50, 80),
  figure('Positive Cash Flow Years', 'cfo_pos', 'high', 'fy', 2, 4),
  figure('Cash Flow Growth', 'cfo_growth', 'high', 'fy', 5, 15),
  figure('Other Income Share', 'other_income_share', 'low', 'ttm', 10, 30),
  figure('One-off Items Share', 'exceptional_share', 'low', 'ttm', 5, 20),
  figure('Receivable Days', 'receivable_days', 'low', 'fy e3', 45, 90),
  figure('Asset Turnover', 'asset_turnover', 'none', 'fy', undefined, undefined, 'min'),
  figure('Fixed Asset Turnover', 'fixed_asset_turnover', 'none', 'fy', undefined, undefined, 'min'),
  figure('P/E vs Its Own Usual', 'pe_vs_median', 'none', 'now'),
  figure('P/B', 'pb', 'none', 'now'),
  figure('P/S', 'ps', 'none', 'now'),
  figure('EV to EBITDA', 'ev_ebitda', 'none', 'now'),
  figure('P/E to Growth (PEG)', 'peg', 'none', 'now'),
  figure('Dividend Yield', 'div_yield', 'none', 'now', undefined, undefined, 'min'),
  figure('Dividend Years', 'div_years', 'high', 'fy', 2, 5),
  figure('Dividend Payout', 'payout', 'none', 'fy'),
  figure('EPS', 'eps', 'none', 'ttm', undefined, undefined, 'min'),
  figure('Book Value per Share', 'bvps', 'none', 'fy', undefined, undefined, 'min'),
  figure('Dividend per Share', 'dps', 'none', 'fy', undefined, undefined, 'min'),
  figure('Net Interest Margin', 'nim', 'high', 'fy', 2.5, 3.5),
  figure('Gross NPA', 'gnpa', 'low', 'fy', 2, 5),
  figure('Net NPA', 'nnpa', 'low', 'fy', 1, 3),
  figure('CASA', 'casa', 'high', 'fy', 30, 40),
  figure('Capital Adequacy', 'car', 'high', 'fy', 12, 15),
];
// The four figures the screener always had. Their own min / max stay as they were; `ways` here
// are the extra checks that ride the new table (none is picked until the user picks one).
const OLD_FIGURES = [
  figure('ROE', 'roe', 'high', 'e3 e5 a3 a5', 10, 20),
  figure('ROCE', 'roce', 'high', 'e3 e5 a3 a5', 10, 20),
  figure('Debt Ratio', 'de', 'low', 'e3 down2', 0.5, 1),
  figure('PE Ratio', 'pe', 'none', ''),
];
const byName = (figs) => Object.fromEntries(figs.map((f) => [f.name, f]));
const FUND = byName(FUND_FIGURES);
const OLD = byName(OLD_FIGURES);
const FUND_NAMES = Object.keys(FUND);

const EPS = 1e-6;                                                    // "below 10" goes out as "at most 9.999999"
const trim = (v) => String(Number(Number(v).toFixed(6)));
const tidy = (v) => (Math.abs(v) >= 10 ? Math.round(v) : Math.round(v * 10) / 10);

function fundPick(fig, raw) {
  const p = obj(raw);
  const v = num(p.v);
  let a = level(p.a), b = level(p.b);
  if (a == null || b == null || a > b || v != null) { a = null; b = null; }
  const side = (p.side === 'min' || p.side === 'max') && (v != null || fig.kind === 'none') ? p.side : null;
  return { a, b, v, side, way: fig.ways.includes(p.way) ? p.way : null };
}
// Does tonight's table hold this way of the figure? Yes when the API sent no list.
function wayServed(fig, key, metrics) {
  if (!list(metrics).length) return true;
  const w = FUND_WAYS[key];
  const m = metrics.find((x) => x && x.key === fig.id);
  const v = m && list(m.variants).find((x) => x && x.key === w.period);
  if (!v) return false;
  const modes = list(v.modes);
  if (w.mode === 'every') return modes.includes('every') && list(v.every).map(Number).includes(w.n);
  return modes.includes(w.mode === 'fixed' ? w.fixed.way : w.mode);
}
// A saved way is kept as it is, served or not (the API answers for it); without one the card
// starts on its first way the table holds.
function wayOf(fig, pick, metrics) {
  return FUND_WAYS[pick.way || fig.ways.find((k) => wayServed(fig, k, metrics)) || fig.ways[0]];
}
// The two numbers that split the scale into three levels, or null when there are none tonight.
function bandsOf(fig, way, fundamentals) {
  if (fig.kind === 'none') {
    const s = obj(obj(fundamentals.stats)[fig.id + '_' + way.period]);
    const p25 = num(s.p25), p75 = num(s.p75);
    if (p25 == null || p75 == null) return null;
    const t1 = tidy(p25), t2 = tidy(p75);
    return t1 < t2 ? { t1, t2 } : null;
  }
  // The server's pair is used whole or not at all.
  const g = list(obj(fundamentals.guide)[fig.id]);
  const s1 = num(g[0]), s2 = num(g[1]);
  return s1 != null && s2 != null && s1 < s2 ? { t1: s1, t2: s2 } : { t1: fig.t1, t2: fig.t2 };
}
const fixedToken = (fig, way) => {
  const f = way.fixed;
  return [fig.id, way.period, f.way, f.min == null ? '' : trim(f.min), f.max == null ? '' : trim(f.max), f.n == null ? '' : f.n].join(':');
};
const allThree = (p) => p.a === 0 && p.b === 2;                       // every level on = nothing left out
function fundToken(fig, raw, fundamentals) {
  const pick = fundPick(fig, raw);
  const way = wayOf(fig, pick, fundamentals.metrics);
  if (way.mode === 'flag') return fig.id + ':' + way.period + ':flag:::';
  if (way.mode === 'fixed') return fixedToken(fig, way);
  let min = '', max = '';
  if (pick.v != null) {
    const side = pick.side || fig.side || (fig.kind === 'high' ? 'min' : 'max');
    if (side === 'min') min = trim(pick.v); else max = trim(pick.v);
  } else {
    const t = bandsOf(fig, way, fundamentals);
    if (pick.a == null || allThree(pick) || !t) return null;
    // On a "less is better" figure the best side is still drawn on the right.
    const lo = fig.kind === 'low' ? 2 - pick.b : pick.a;
    const hi = fig.kind === 'low' ? 2 - pick.a : pick.b;
    if (lo > 0) min = trim(lo === 1 ? t.t1 : t.t2);
    if (hi < 2) max = trim((hi === 1 ? t.t2 : t.t1) - EPS);
  }
  const every = way.mode === 'every';
  return [fig.id, way.period, every ? 'every' : 'level', min, max, every ? way.n : ''].join(':');
}
// ROE, ROCE and Debt Ratio: the card's own range, held in each of the last n years or on their
// average, or a direction.
function oldFigureToken(fig, raw, range) {
  const key = fundPick(fig, raw).way;
  if (!key) return null;
  const way = FUND_WAYS[key];
  if (way.mode === 'fixed') return fixedToken(fig, way);
  const every = way.mode === 'every';
  const [lo, hi] = range;
  const at = fig.kind === 'low' ? hi : lo;
  if (at == null) return null;
  return [fig.id, way.period, every ? 'every' : 'level', fig.kind === 'low' ? '' : trim(at), fig.kind === 'low' ? trim(at) : '', every ? way.n : ''].join(':');
}
// An end of an old filter's range still at the filter's widest value leaves nothing out, so it is
// not a condition ("ROCE of -300% or more in each of 5 years").
const WIDEST = { ROE: [0, 100], ROCE: [0, 100], 'Debt Ratio': [0, 10], 'PE Ratio': [0, 40000] };
function narrowedRange(range, live, name) {
  const limits = Array.isArray(live) && num(live[0]) != null && num(live[1]) != null ? live.map(Number) : WIDEST[name];
  const lo = num(list(range)[0]), hi = num(list(range)[1]);
  return [lo != null && lo > limits[0] ? lo : null, hi != null && hi < limits[1] ? hi : null];
}
// ranges / live: { ROE: [lo, hi], ROCE: ..., 'Debt Ratio': ... } - the screen's own and the widest today.
function fundTokensOf(active, fundFilters, ranges, live, night) {
  const picks = obj(fundFilters);
  const fundamentals = obj(obj(night).fundamentals);
  return list(active).map((name) => (own(FUND, name) ? fundToken(FUND[name], picks[name], fundamentals)
    : own(OLD, name) ? oldFigureToken(OLD[name], picks[name], narrowedRange(obj(ranges)[name], obj(live)[name], name)) : null)).filter(Boolean);
}

// ---- technicals of the nightly table (techRegistry.mjs, techState.mjs) ------------
// One pick per series, so "the 50 EMA is rising" and "the 200 EMA is rising" can both be asked.
const NIGHTS = [3, 5, 7, 10];
const DEFAULT_NIGHTS = 5;
const dailyWeekly = (prefix) => [20, 50, 100, 200].flatMap((p) => [prefix + '_d' + p, prefix + '_w' + p]);
// own: which way an own number runs (ge = or more, le = or less); bounds: how far it may go.
const TECH = {
  'Time above the EMA': { own: 'ge', ways: [], keys: dailyWeekly('above'), bounds: [1, 180], weekly: [1, 52] },
  'Rising or falling EMA': { own: 'ge', ways: ['now', 'held', 'cross'], keys: dailyWeekly('slope'), bounds: [-100, 100] },
  'Strength vs Nifty': { own: 'ge', ways: ['now', 'held', 'rise', 'cross'], keys: ['rs_3m', 'rs_6m', 'rs_1y'], bounds: [1, 99] },
  'Price change': { own: 'ge', ways: [], keys: ['chg_1w', 'chg_1m', 'chg_3m', 'chg_6m', 'chg_1y'], bounds: [-100, 10000] },
  'Near the 52-week low': { own: 'le', ways: ['now', 'held'], keys: ['low52'], bounds: [0.5, 1000] },
  'Usual daily move': { own: 'le', ways: ['now', 'held', 'cross'], keys: ['atr'], bounds: [0.5, 100] },
  'Traded value': { own: 'ge', ways: ['now', 'held', 'rise'], keys: ['tv'], bounds: [0.1, 100000] },
};
const RSI = { own: 'ge', ways: ['now', 'held', 'rise', 'cross'], keys: ['rsi_d', 'rsi_w', 'rsi_m'], bounds: [0, 100] };
const TECH_NAMES = Object.keys(TECH);

function ownBounds(fig, key, metrics) {
  const built = fig.weekly && /_w\d+$/.test(key) ? fig.weekly : fig.bounds;
  for (const fam of list(metrics)) {
    const s = list(fam && fam.series).find((x) => x && x.key === key);
    if (!s) continue;
    const max = s.own_max != null ? s.own_max : fam.own_max;
    return [Number.isFinite(fam.own_min) ? fam.own_min : built[0], Number.isFinite(max) ? max : built[1]];
  }
  return built;
}
function techToken(fig, key, raw, metrics) {
  const p = obj(raw);
  const way = fig.ways.includes(p.way) ? p.way : 'now';
  const n = NIGHTS.includes(Number(p.n)) ? Number(p.n) : DEFAULT_NIGHTS;
  let sel;
  if (num(p.v) != null) {
    const [lo, hi] = ownBounds(fig, key, metrics);
    sel = fig.own + String(Math.round(Math.min(hi, Math.max(lo, num(p.v))) * 100) / 100 || 0);
  } else {
    const a = level(p.a), b = level(p.b);
    if (a == null || b == null || b < a || allThree({ a, b })) return null;
    sel = a === b ? String(a) : '' + a + b;
  }
  return key + ':' + way + ':' + sel + ':' + (way === 'now' ? '' : n);
}
function techTokensOf(active, techFilters, night) {
  const metrics = obj(obj(night).technical).metrics;
  return list(active).filter((name) => own(TECH, name)).flatMap((name) => {
    const picks = obj(obj(obj(techFilters)[name]).picks);
    return TECH[name].keys.filter((k) => own(picks, k)).map((k) => techToken(TECH[name], k, picks[k], metrics)).filter(Boolean);
  });
}
// The RSI card keeps its own range; "held for 5 sessions" and the like go beside it, and only
// when the range is exactly one of the card's levels (or two next to each other).
const RSI_LEVELS = { '0-40': [0, 0], '40-60': [1, 1], '60-100': [2, 2], '0-60': [0, 1], '40-100': [1, 2] };
function rsiTokensOf(rows, ways) {
  return ['daily', 'weekly', 'monthly'].map((tf, i) => {
    const w = obj(obj(ways)[tf]);
    const row = list(rows).find((r) => r && r.timeframe === tf);
    const at = row && RSI_LEVELS[Number(row.min) + '-' + Number(row.max)];
    return at && RSI.ways.includes(w.way) && w.way !== 'now' ? techToken(RSI, RSI.keys[i], { a: at[0], b: at[1], way: w.way, n: w.n }) : null;
  }).filter(Boolean);
}

// ---- Play With Volume (volRegistry.mjs, volState.mjs) --------------------------
const VT = 'Volume Traces', PD = 'Price vs Delivery', DL = 'Delivery %', UD = 'Up days vs down days';
const VOL_NAMES = [VT, PD, DL, UD];
const VOL = {
  sizes: [2, 3, 5], steps: ['first', 'quiet', 'second'], firstWithin: [1, 3, 5, 10, 20, 60], quietFor: [5, 10, 20],
  secondWithin: [1, 3, 5, 10], secondGap: [3, 5, 10], sides: ['up', 'flat', 'down', 'any'], ways: ['', 'h5', 'h10', 'h20', 'n5'],
  vs: ['', 'below', 'near', 'above'], what: ['v20', 'v50', 'dlv'], max: 8, size: 3,
  defaults: { first: { n: 10, dl: false, dn: false }, quiet: { n: 5, bx: false }, second: { n: 5, m: 5, ab: false, dl: false } },
};
// Volume Traces and Delivery % kept their names. A screen saved with their old settings has no
// entry of its own in volFilters and keeps the old card and the old request.
const isVolNew = (name, volFilters) => (name === PD || name === UD ? true : (name === VT || name === DL) && own(volFilters, name));
const oneOf = (v, choices, d) => (choices.includes(Number(v)) ? Number(v) : d);
const flags = (o, keys) => keys.filter((k) => !!o[k]).sort().join('.');
function levelsText(r) {                                             // one level, or two next to each other
  const a = level(r.a), b = level(r.b);
  if (a == null || b == null || a > b) return '';
  return a === b ? String(a) : b - a === 1 ? '' + a + b : '';
}
const VOL_TOKEN = {
  [VT](r) {
    if (!VOL.steps.includes(r.step)) return null;
    const o = obj(obj(r.opts)[r.step]), d = VOL.defaults[r.step];
    const head = 'vt:' + r.step + ':' + oneOf(r.size, VOL.sizes, VOL.size) + ':';
    if (r.step === 'first') return head + oneOf(o.n, VOL.firstWithin, d.n) + '::' + flags(o, ['dl', 'dn']);
    if (r.step === 'quiet') return head + oneOf(o.n, VOL.quietFor, d.n) + '::' + flags(o, ['bx']);
    return head + oneOf(o.n, VOL.secondWithin, d.n) + ':' + oneOf(o.m, VOL.secondGap, d.m) + ':' + flags(o, ['ab', 'dl']);
  },
  [PD](r) {                                                          // one side alone = the other may do anything
    const side = (v) => (VOL.sides.includes(v) ? v : 'any');
    const price = side(r.price), dlv = side(r.dlv);
    return price === 'any' && dlv === 'any' ? null : 'pd:' + price + ':' + dlv + ':' + (VOL.ways.includes(r.way) ? r.way : '');
  },
  [DL](r) {
    const sel = levelsText(r), vs = VOL.vs.includes(r.vs) ? r.vs : '';
    return sel || vs ? 'dl:' + sel + ':' + vs : null;
  },
  [UD](r) {
    const sel = levelsText(r);
    return sel ? 'ud:' + (VOL.what.includes(r.what) ? r.what : 'v20') + ':' + sel : null;
  },
};
function volTokensOf(active, volFilters) {
  return list(active).filter((name) => isVolNew(name, volFilters)).map((name) => VOL_TOKEN[name](obj(obj(volFilters)[name]))).filter(Boolean).slice(0, VOL.max);
}

// ---- what a screen asks of the server, and what cannot be carried over -----------
// Which of tonight's answers this screen needs, so a screen without the new cards asks for nothing.
function nightNeeds(saved) {
  const active = list(obj(saved).activeFilters);
  const techFilters = obj(obj(saved).techFilters);
  return {
    fundamentals: active.some((name) => own(FUND, name)),
    technical: active.some((name) => own(TECH, name) && Object.values(obj(obj(techFilters[name]).picks)).some((p) => num(obj(p).v) != null)),
  };
}

// Reasons this screen cannot be built as the site shows it, in plain words ([] = none). The site
// reads a value it does not know as the card's default; here that is a card the site has changed
// since this version, and the default would be a different list of stocks.
function savedFilterGaps(saved, night) {
  const s = obj(saved);
  const active = list(s.activeFilters);
  const fundamentals = obj(obj(night).fundamentals);
  const out = [];
  const strange = (name, what, v) => out.push('"' + name + '" is saved with a setting Stockkar Algo does not know yet (' + what + ' "' + String(v).slice(0, 40) + '")');
  const check = (name, what, v, known) => { if (v != null && v !== '' && !known.includes(v) && !known.includes(Number(v))) strange(name, what, v); };
  active.forEach((name) => {
    if (own(FUND, name) || own(OLD, name)) {
      const fig = own(FUND, name) ? FUND[name] : OLD[name];
      const raw = obj(obj(s.fundFilters)[name]);
      check(name, 'way', raw.way, own(OLD, name) ? ['now', ...fig.ways] : fig.ways);
      if (own(OLD, name)) return;
      const pick = fundPick(fig, raw);
      const way = wayOf(fig, pick, fundamentals.metrics);
      if (way.mode !== 'flag' && way.mode !== 'fixed' && pick.a != null && !allThree(pick) && !bandsOf(fig, way, fundamentals)) {
        const s1 = obj(obj(fundamentals.stats)[fig.id + '_' + way.period]);
        out.push('"' + name + '" uses the market\'s own levels, ' + (fundamentals.pro === false ? 'which Stockkar gives to Pro members only'
          : (num(s1.p25) != null && num(s1.p75) != null ? 'and tonight they are too close together to tell apart' : 'and stockkar.in did not send tonight\'s')));
      }
    } else if (own(TECH, name)) {
      Object.entries(obj(obj(obj(s.techFilters)[name]).picks)).forEach(([key, pick]) => {
        if (!TECH[name].keys.includes(key)) return strange(name, 'series', key);
        check(name, 'way', obj(pick).way, ['now', ...TECH[name].ways]);
        check(name, 'sessions', obj(pick).n, NIGHTS);
      });
    } else if (name === 'RSI') {
      Object.entries(obj(s.rsiWays)).forEach(([tf, w]) => {
        check(name, 'way (' + tf + ')', obj(w).way, RSI.ways);
        check(name, 'sessions (' + tf + ')', obj(w).n, NIGHTS);
      });
    } else if (isVolNew(name, s.volFilters)) {
      const r = obj(obj(s.volFilters)[name]);
      const o = obj(obj(r.opts)[r.step]);
      if (name === VT) {
        check(name, 'part', r.step, VOL.steps);
        check(name, 'size', r.size, VOL.sizes);
        check(name, 'days', o.n, { first: VOL.firstWithin, quiet: VOL.quietFor, second: VOL.secondWithin }[r.step] || [o.n]);
        if (r.step === 'second') check(name, 'dead days', o.m, VOL.secondGap);
      } else if (name === PD) {
        check(name, 'price', r.price, VOL.sides);
        check(name, 'delivery', r.dlv, VOL.sides);
        check(name, 'time', r.way, VOL.ways);
      } else if (name === DL) check(name, 'against', r.vs, VOL.vs);
      else check(name, 'compare', r.what, VOL.what);
    }
  });
  return out;
}

// The tables in the oracle's shape, for the test that holds them to the site's.
const TABLES = {
  ways: FUND_WAYS, figures: FUND_FIGURES, oldFigures: OLD_FIGURES,
  series: Object.fromEntries([...Object.entries(TECH), ['RSI', RSI]].map(([name, f]) => [name, { own: f.own, ways: f.ways, keys: f.keys }])),
  nights: NIGHTS, defaultNights: DEFAULT_NIGHTS, volume: VOL,
};

module.exports = { FUND_NAMES, TECH_NAMES, VOL_NAMES, TABLES, fundTokensOf, techTokensOf, rsiTokensOf, volTokensOf, isVolNew, nightNeeds, savedFilterGaps };
