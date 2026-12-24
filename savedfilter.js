'use strict';
// Saved-screener guard (2026-09-08).
//
// stockkar.in has NO "stocks for saved filter X" endpoint: its page downloads
// the filter config and its frontend translates it into a stocks query.
// savedfilter-query.js is a faithful port of that translation; this module
// answers one question for the guard in server.js: does the port act on (or,
// like the site, deliberately ignore) every filter name this saved screener
// carries? A name the port has never seen used to be silently DROPPED - a less
// restrictive query, a wider universe, wrong stocks. It is refused instead, by
// name, so the mapping gets added before a basket is ever loaded.
//
// Pure and dependency-free (beyond the port) so it unit-tests without a server.

const { HANDLED_FILTER_NAMES, normalizeActiveFilterNames } = require('./savedfilter-query');

// Names are compared EXACTLY after the site's own legacy-name normalisation -
// that is how the page matches them (activeFilters.includes(name)).
function unknownSavedFilterNames(activeFilters, handled = HANDLED_FILTER_NAMES) {
  return normalizeActiveFilterNames(activeFilters)
    .map(n => String(n || '').trim())
    .filter(n => n && !handled.includes(n));
}

// Is this saved item a Stocklab screener at all (2026-12-24)? null, or why not in words
// that follow the screener's name. The Rotation page and the old Demand Checker save into
// the same list on stockkar.in, which hides both from Stocklab. An item with no list of
// cards, and nothing set on the cards every screen starts with, holds no condition:
// translated, it is nearly the whole market.
const OTHER_PAGES = { 'Rotation Filter': 'the Rotation page', 'Demand Filter': 'the Demand Checker' };
const STARTING_SETTINGS = ['marketCapRange', 'marketCapSize', 'selectedBaskets', 'selectedIndustries', 'swingUniverse', 'closePriceRange', 'stockExchange'];
function notAStocklabScreener(item) {
  const page = OTHER_PAGES[item && item.type];
  if (page) return 'was saved on ' + page + ' of stockkar.in, not on Stocklab';
  const f = item && item.filters;
  if (!f || typeof f !== 'object' || Array.isArray(f)) return 'came back without its filters';
  if (!Array.isArray(f.activeFilters) && !STARTING_SETTINGS.some(k => f[k] !== undefined && f[k] !== null)) return 'has no Stocklab filters in it';
  return null;
}

module.exports = { unknownSavedFilterNames, notAStocklabScreener, HANDLED_FILTER_NAMES };
