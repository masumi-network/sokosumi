import assert from 'node:assert/strict';
import vm from 'node:vm';
import { test } from 'vitest';
import source from '../public/cookie-consent.js?raw';
const key = 'cmo-cookie-consent-v1';
function browser({ choice, age = 0, gpc = false, analytics = 'G-TEST', gtm, geo = { consentRequired: true }, shared, hostname = 'www.cmo.xyz' } = {}) {
  const nodes = [];
  const scripts = [];
  const cookies = [];
  const storage = new Map();
  if (choice) storage.set(key, JSON.stringify({ choice, at: Date.now() - age }));
  const element = () => {
    const node = { dataset: {}, children: [], handlers: {}, removed: false,
      setAttribute() {}, focus() {}, remove() { this.removed = true; },
      append(...children) { this.children.push(...children); },
      addEventListener(name, handler) { this.handlers[name] = handler; },
      querySelector() { return this.children[0]; },
    };
    nodes.push(node);
    return node;
  };
  const settings = element();
  const document = {
    currentScript: { dataset: { analytics, ...(gtm ? { gtm } : {}) } },
    createElement: element,
    querySelectorAll: () => [settings],
    head: { append: (script) => scripts.push(script) },
    body: { append() {} },
    get cookie() { return `_ga=existing; necessary=keep${shared ? `; cmo_consent=${shared}` : ''}`; },
    set cookie(value) { cookies.push(value); },
  };
  const state = { reloads: 0, geoCalls: 0 };
  const fetch = async () => {
    state.geoCalls++;
    if (geo instanceof Error) throw geo;
    return { json: async () => geo };
  };
  const window = { addEventListener() {} };
  vm.runInNewContext(source, {
    window, document, navigator: { globalPrivacyControl: gpc },
    location: { hostname, reload() { state.reloads++; } },
    localStorage: { getItem: (k) => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    Date, fetch,
  });
  return { scripts, cookies, window, state, storage,
    open: () => settings.handlers.click(),
    choose(value) { nodes.findLast((node) => node.dataset.cookieChoice === value).handlers.click(); },
    choiceShown: () => nodes.some((node) => node.dataset.cookieChoice),
    acceptDisabled: () => nodes.findLast((node) => node.dataset.cookieChoice === 'accepted')?.disabled,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('fresh and rejected visits send no analytics and preserve necessary cookies', async () => {
  for (const choice of [undefined, 'rejected']) {
    const b = browser({ choice });
    await settle();
    assert.equal(b.scripts.length, 0);
    assert.ok(b.cookies.length > 0);
    assert.ok(b.cookies.every((value) => value.startsWith('_ga=') || value.startsWith('cmo_consent=denied')));
  }
});
test('acceptance loads once with advertising disabled', async () => {
  const b = browser();
  await settle();
  b.choose('accepted'); b.open(); b.choose('accepted');
  assert.equal(b.scripts.length, 1);
  const config = b.window.dataLayer.find((args) => args[0] === 'config')[2];
  assert.equal(config.allow_google_signals, false);
  assert.equal(config.allow_ad_personalization_signals, false);
  assert.equal(config.cookie_update, false);
  assert.equal(JSON.parse(b.storage.get(key)).choice, 'accepted');
});
test('outside consent regions analytics loads without a banner', async () => {
  const b = browser({ geo: { consentRequired: false } });
  await settle();
  assert.equal(b.scripts.length, 1);
  assert.equal(b.choiceShown(), false);
});
test('unknown region fails closed and shows the banner', async () => {
  const b = browser({ geo: new Error('offline') });
  await settle();
  assert.equal(b.scripts.length, 0);
  assert.equal(b.choiceShown(), true);
});
test('GPC blocks default analytics outside consent regions', async () => {
  const b = browser({ gpc: true, geo: { consentRequired: false } });
  await settle();
  assert.equal(b.scripts.length, 0);
  assert.equal(b.state.geoCalls, 0);
});
test('an opt-out never expires', async () => {
  const b = browser({ choice: 'rejected', age: 400 * 86400000, geo: { consentRequired: false } });
  await settle();
  assert.equal(b.scripts.length, 0);
});
test('saved consent expires after 180 days', () => {
  assert.equal(browser({ choice: 'accepted' }).scripts.length, 1);
  assert.equal(browser({ choice: 'accepted', age: 181 * 86400000 }).scripts.length, 0);
});
test('GPC overrides saved acceptance', () => {
  const b = browser({ choice: 'accepted', gpc: true });
  b.open();
  assert.equal(b.scripts.length, 0);
  assert.equal(b.acceptDisabled(), true);
  b.choose('accepted');
  assert.equal(b.scripts.length, 0);
  assert.equal(JSON.parse(b.storage.get(key)).choice, 'rejected');
});
test('withdrawal disables collection and reloads after clearing cookies', () => {
  const b = browser({ choice: 'accepted' });
  b.open(); b.choose('rejected');
  assert.equal(b.window['ga-disable-G-TEST'], true);
  assert.equal(b.state.reloads, 1);
  assert.ok(b.cookies.length > 0);
});
test('a later acceptance reverses rejection in the same session', async () => {
  const b = browser();
  await settle();
  b.choose('rejected'); b.open(); b.choose('accepted');
  assert.equal(b.window['ga-disable-G-TEST'], false);
  assert.equal(b.scripts.length, 1);
});
test('legal pages never load analytics even with consent', () => {
  assert.equal(browser({ choice: 'accepted', analytics: null }).scripts.length, 0);
});
test('a choice made on the other host applies here', async () => {
  const granted = browser({ shared: 'granted' });
  await settle();
  assert.equal(granted.scripts.length, 1);
  assert.equal(granted.state.geoCalls, 0);
  const denied = browser({ shared: 'denied', geo: { consentRequired: false } });
  await settle();
  assert.equal(denied.scripts.length, 0);
});
test('a choice is shared with app.cmo.xyz through a .cmo.xyz cookie', async () => {
  const b = browser();
  await settle();
  b.choose('accepted');
  assert.ok(b.cookies.some((value) => value.startsWith('cmo_consent=granted;') && value.endsWith('domain=.cmo.xyz')));
  b.open(); b.choose('rejected');
  assert.ok(b.cookies.some((value) => value.startsWith('cmo_consent=denied;')));
});
test('a saved choice from before the shared cookie is copied into it', () => {
  const b = browser({ choice: 'accepted' });
  assert.ok(b.cookies.some((value) => value.startsWith('cmo_consent=granted;')));
});
test('previews keep the consent cookie on their own host', async () => {
  const b = browser({ hostname: 'cmo-website-git-x.vercel.app' });
  await settle();
  b.choose('accepted');
  assert.ok(b.cookies.some((value) => value.startsWith('cmo_consent=granted;') && !value.includes('domain=')));
});
test('banner measures rendered height into --cookie-bar-h and clears it on choice', async () => {
  const props = new Map();
  let observedHeight = 148;
  let notify;
  let disconnected = false;
  const nodes = [];
  const element = () => {
    const node = {
      dataset: {}, children: [], handlers: {}, removed: false,
      setAttribute() {}, focus() {}, remove() { this.removed = true; },
      append(...children) { this.children.push(...children); },
      addEventListener(name, handler) { this.handlers[name] = handler; },
      querySelector() { return this.children[0]; },
      getBoundingClientRect() { return { height: observedHeight }; },
    };
    nodes.push(node);
    return node;
  };
  const document = {
    currentScript: { dataset: { analytics: 'G-TEST' } },
    documentElement: {
      style: {
        setProperty(name, value) { props.set(name, value); },
        removeProperty(name) { props.delete(name); },
      },
    },
    createElement: element,
    querySelectorAll: () => [],
    head: { append() {} },
    body: { append() {} },
    get cookie() { return ''; },
    set cookie(_) {},
  };
  const window = { addEventListener() {}, removeEventListener() {} };
  class ResizeObserver {
    constructor(cb) { notify = cb; }
    observe() {}
    disconnect() { disconnected = true; }
  }
  vm.runInNewContext(source, {
    window, document, ResizeObserver,
    navigator: { globalPrivacyControl: false },
    location: { hostname: 'www.cmo.xyz', reload() {} },
    localStorage: { getItem() { return null; }, setItem() {} },
    Date,
    fetch: async () => ({ json: async () => ({ consentRequired: true }) }),
  });
  await settle();
  assert.equal(props.get('--cookie-bar-h'), '148px');
  observedHeight = 194.2;
  notify();
  assert.equal(props.get('--cookie-bar-h'), '195px');
  nodes.findLast((node) => node.dataset.cookieChoice === 'rejected').handlers.click();
  assert.equal(disconnected, true);
  assert.equal(props.has('--cookie-bar-h'), false);
});

test('GTM loads alongside GA4 only after consent and stays off under GPC or rejection', async () => {
  const denied = browser({ choice: 'rejected', gtm: 'GTM-TEST' });
  await settle();
  assert.equal(denied.scripts.length, 0);

  const gpc = browser({ choice: 'accepted', gpc: true, gtm: 'GTM-TEST' });
  await settle();
  assert.equal(gpc.scripts.length, 0);

  const accepted = browser({ choice: 'accepted', gtm: 'GTM-TEST' });
  await settle();
  assert.equal(accepted.scripts.length, 2);
  assert.ok(accepted.scripts.some((s) => s.src.includes('gtag/js?id=G-TEST')));
  assert.ok(accepted.scripts.some((s) => s.src.includes('gtm.js?id=GTM-TEST')));
  assert.ok(accepted.window.dataLayer.some((entry) => entry && entry.event === 'gtm.js'));
});
