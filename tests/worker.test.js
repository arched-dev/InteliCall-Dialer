import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

test('a transient migration error does not disable the worker until restart', async (t) => {
  let receive;
  let fail = true;
  const event = { addListener() {} };
  const area = { async setAccessLevel() {}, async get() { return {}; }, onChanged: event };
  const mock = {
    storage: {
      local: area, onChanged: event,
      sync: { ...area, async get() {
        if (fail) throw new Error('storage unavailable');
        return {};
      } },
    },
    runtime: { id: 'test', onMessage: { addListener(fn) { receive = fn; } }, onInstalled: event, onStartup: event },
    contextMenus: { onClicked: event },
  };
  t.mock.method(globalThis, 'fetch', () => { throw new Error('unexpected request'); });
  globalThis.chrome = mock;
  globalThis.self = { location: { origin: 'test' } };
  t.after(() => { delete globalThis.chrome; delete globalThis.self; });
  await import('../background.js');
  const status = () => new Promise(resolve => receive({ type: 'status' }, { id: 'test', origin: 'test' }, resolve));
  assert.equal((await status()).error, 'internal');
  fail = false;
  assert.equal((await status()).connected, false);
});

test('losing the reply after dispatch must not dial again through the OS', async () => {
  let click;
  let native = 0;
  let sent = 0;
  const made = [];
  const element = () => {
    const node = { style: {}, attachShadow: element, matches() {}, append() {}, setAttribute() {}, addEventListener() {}, showPopover() {}, click() { native++; } };
    made.push(node);
    return node;
  };
  class Element {
    matches() { return true; }
    getAttribute() { return 'tel:204'; }
  }
  vm.runInNewContext(readFileSync(new URL('../js/content.js', import.meta.url), 'utf8'), {
    Element, window: { addEventListener(name, fn) { click = fn; } },
    document: { createElementNS: (_, tag) => element(tag), documentElement: element(), querySelectorAll: () => [] },
    MutationObserver: class { observe() {} },
    CSSStyleSheet: class { replaceSync() {} }, setTimeout() {}, clearTimeout() {},
    chrome: { runtime: { id: 'test', async sendMessage() { sent++; throw new Error('reply lost'); } } },
  });
  await click({ isTrusted: true, button: 0, composedPath: () => [new Element()], preventDefault() {} });
  assert.equal(sent, 1);
  assert.equal(native, 0);
  assert.ok(made.some((node) => /phone is ringing/.test(node.textContent)), 'the user is told');
});

test('putting the computer clock back does not block a number', async (t) => {
  let receive;
  let calls = { 204: Date.now() + 3_600_000 };
  const event = { addListener() {} };
  const area = { async setAccessLevel() {}, async get() { return {}; }, onChanged: event };
  globalThis.chrome = {
    storage: {
      sync: area,
      local: { ...area, async get() { return { link: 'https://api.intelicall.co.uk/call.php?key_ext=TEST&number=' }; } },
      session: { async get() { return { calls: { ...calls } }; }, async set(value) { calls = value.calls; } },
    },
    runtime: { id: 'test', onMessage: { addListener(fn) { receive = fn; } }, onInstalled: event, onStartup: event },
    contextMenus: { onClicked: event },
  };
  globalThis.self = { location: { origin: 'test' } };
  t.mock.method(globalThis, 'fetch', async () => ({ ok: true }));
  t.after(() => { delete globalThis.chrome; delete globalThis.self; });
  await import('../background.js?clock');
  const call = () => new Promise((resolve) => receive({ type: 'call', number: '204' }, { id: 'test', origin: 'test' }, resolve));
  assert.deepEqual(await call(), { ok: true });
  assert.equal((await call()).error, 'repeat');
});
