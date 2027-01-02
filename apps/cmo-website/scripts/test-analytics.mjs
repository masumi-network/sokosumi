import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'vitest';
import source from '../public/analytics.js?raw';

function load({ gtag } = {}) {
  const listeners = {};
  const card = (name, price) => ({
    querySelector: (selector) => ({
      '.pr-card__name': { textContent: ` ${name} ` },
      '[data-plan-price]': { textContent: price },
    })[selector] ?? null,
  });
  const document = {
    readyState: 'complete',
    addEventListener: (name, handler) => { listeners[name] = handler; },
    querySelector: (selector) => selector === '[data-billing-btn][aria-pressed="true"]'
      ? { dataset: { billingBtn: 'monthly' } }
      : null,
    querySelectorAll: (selector) => selector === '.pr-card' ? [card('Starter', '$200'), card('Scale', '$1,000')] : [],
    getElementById: () => null,
    documentElement: { scrollHeight: 2000 },
  };
  const window = { gtag };
  vm.runInNewContext(source, { window, document, addEventListener() {}, URL });
  return { api: window.cmoAnalytics, listeners, window };
}

test('links map to funnel events', () => {
  const mapped = load().api.linkEvent;
  const linkEvent = (...args) => JSON.parse(JSON.stringify(mapped(...args)));
  assert.deepEqual(linkEvent('https://app.cmo.xyz/signup', 'hero'), ['sign_up_start', { cta_location: 'hero' }]);
  assert.deepEqual(linkEvent('https://app.cmo.xyz/login', 'nav_login'), ['login_start', { cta_location: 'nav_login' }]);
  assert.deepEqual(linkEvent('https://cal.com/patricktobler', 'final_call'), ['schedule_call', { cta_location: 'final_call' }]);
  assert.deepEqual(linkEvent('mailto:business@utxo.ag'), ['contact_click', { cta_location: 'inline' }]);
  assert.deepEqual(linkEvent('#pricing'), ['nav_click', { nav_target: 'pricing', cta_location: 'inline' }]);
  assert.deepEqual(linkEvent('/waitlist', 'hero'), ['waitlist_click', { cta_location: 'hero' }]);
  assert.deepEqual(linkEvent('/pricing', 'nav_pricing'), ['pricing_click', { cta_location: 'nav_pricing' }]);
  assert.equal(linkEvent('/privacy'), null);
  assert.equal(linkEvent('https://www.google.com/preferences/source?q=cmo.xyz'), null);
});

test('plans read as GA4 items with numeric prices', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(load().api.plans())), [
    { item_id: 'starter', item_name: 'Starter', item_category: 'plan', item_variant: 'month', price: 200, index: 0 },
    { item_id: 'scale', item_name: 'Scale', item_category: 'plan', item_variant: 'month', price: 1000, index: 1 },
  ]);
});

test('clicks send nothing without consent and send the event with it', () => {
  const link = (href, cta) => ({ closest: () => ({ dataset: { cta }, textContent: 'Try Cuso free', href, getAttribute: () => href }) });
  assert.doesNotThrow(() => load().listeners.click({ target: link('https://app.cmo.xyz/signup', 'hero') }));
  const sent = [];
  load({ gtag: (...args) => sent.push(args) }).listeners.click({ target: link('https://app.cmo.xyz/signup', 'hero') });
  assert.deepEqual(sent.map((args) => args[1]), ['cta_click', 'sign_up_start']);
});

test('town clicks before consent are neither sent nor queued', () => {
  const { api, window } = load();
  api.townClick('shop', 'foldaway', 'instagram');
  assert.equal(window.dataLayer, undefined);
  window.dataLayer = [];
  api.townClick('metric', 'studio', 'analytics', 'engagements');
  assert.deepEqual(window.dataLayer, []);
  assert.equal(window.cmoAnalyticsQueue, undefined);
});

test('town clicks send only the demo identifiers to GA4 and GTM after consent', () => {
  const { api, window } = load();
  const sent = [];
  window.gtag = (...args) => sent.push(args);
  window.dataLayer = [];
  api.townClick('shop', 'foldaway', 'instagram');
  api.townClick('metric', 'studio', 'analytics', 'views');
  const event = 'cuso_town_click';
  const expected = [
    { town_action: 'shop', business: 'foldaway', channel: 'instagram' },
    { town_action: 'metric', business: 'studio', channel: 'analytics', metric: 'views' },
  ];
  assert.deepEqual(structuredClone(sent), expected.map(params => ['event', event, params]));
  assert.deepEqual(structuredClone(window.dataLayer), expected.map(params => ({ event, ...params })));
});

test('reads redesigned pricing page .pr-card items with active billing variant', () => {
  const card = (name, price) => ({
    querySelector: (selector) => selector === '.pr-card__name'
      ? { textContent: name }
      : { textContent: price },
  });
  const document = {
    readyState: 'complete',
    addEventListener() {},
    querySelector: (selector) => selector === '[data-billing-btn][aria-pressed="true"]'
      ? { dataset: { billingBtn: 'yearly' } }
      : null,
    querySelectorAll: (selector) => selector === '.pr-card' ? [card('Starter', '$167'), card('Growth', '$417')] : [],
    getElementById: () => null,
    documentElement: { scrollHeight: 2000 },
  };
  const window = {};
  vm.runInNewContext(source, { window, document, addEventListener() {}, URL });
  assert.deepEqual(JSON.parse(JSON.stringify(window.cmoAnalytics.plans())), [
    { item_id: 'starter', item_name: 'Starter', item_category: 'plan', item_variant: 'year', price: 167, index: 0 },
    { item_id: 'growth', item_name: 'Growth', item_category: 'plan', item_variant: 'year', price: 417, index: 1 },
  ]);
});
