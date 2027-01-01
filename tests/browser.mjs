// End-to-end test in a real Chrome, with no dependencies. Needs Chrome for Testing or Chromium (set CHROME),
// because branded Chrome ignores --load-extension, and openssl for a throwaway certificate.
// api.intelicall.co.uk is mapped to a local mock and every other host is blocked, so no real call can be made.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer as createHttps } from 'node:https';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';

// Set EXTENSION to test an unpacked release instead of the source.
const root = resolve(process.env.EXTENSION ?? join(import.meta.dirname, '..'));
const shots = process.env.SHOTS;
const KEY = 'FAKEKEY123';
const LINK = `https://api.intelicall.co.uk/call.php?key_ext=${KEY}&number=`;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const temp = mkdtempSync(join(tmpdir(), 'intelicall-'));

execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=mock',
  '-keyout', join(temp, 'key.pem'), '-out', join(temp, 'cert.pem')], { stdio: 'ignore' });

const calls = [];
let reply = { status: 200, delay: 0 };
const api = createHttps({ key: readFileSync(join(temp, 'key.pem')), cert: readFileSync(join(temp, 'cert.pem')) }, async (req, res) => {
  calls.push({ url: req.url, headers: req.headers });
  await sleep(reply.delay);
  if (reply.status === 302 && calls.length === 1) {
    res.writeHead(302, { location: '/redirected' }).end();
    return;
  }
  res.writeHead(reply.status === 302 ? 200 : reply.status).end('ok');
}).listen(0, '127.0.0.1');

const pageHtml = `<!doctype html><title>t</title><style>body{margin:0}a,iframe{display:block;height:40px;width:300px;border:0}</style>
<a id=plain href="tel:01632960018"><b id=inner>Call</b></a><a id=intl href="TEL:+44 (0)1632 960 019">Call</a>
<a id=bad href="tel:hello">Call</a><a id=web href="#here">Web</a><div id=shadow style="height:40px"></div>
<iframe srcdoc="<style>body{margin:0}a{display:block;height:40px}</style><a href='tel:01632960021'>Frame</a>"></iframe>
<script>shadow.attachShadow({mode:'open'}).innerHTML='<a href="tel:01632960022" style="display:block;height:40px">Shadow</a>';
setTimeout(()=>{const d=document.createElement('div');d.innerHTML='<a id=late href="tel:01632960020">Late</a>';document.body.append(d)},50)</script>`;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><a href="tel:210"><rect width="300" height="100"/></a></svg>`;
const site = createServer((req, res) => req.url === '/svg' ? res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(svg) : res.writeHead(200, {
  'content-type': 'text/html', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
}).end(pageHtml)).listen(0, '127.0.0.1');
await sleep(100);

// Without this, Chrome's "Open this app?" prompt for tel: links blocks every later click.
mkdirSync(join(temp, 'profile/Default'), { recursive: true });
writeFileSync(join(temp, 'profile/Default/Preferences'), JSON.stringify({ protocol_handler: { excluded_schemes: { tel: true } } }));

const chrome = spawn(process.env.CHROME ?? 'google-chrome', [
  '--headless=new', '--no-sandbox', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${join(temp, 'profile')}`,
  `--load-extension=${root}`, `--disable-extensions-except=${root}`, '--ignore-certificate-errors', '--window-size=900,700',
  `--host-resolver-rules=MAP api.intelicall.co.uk 127.0.0.1:${api.address().port}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`, 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

const socketUrl = await new Promise((done, fail) => {
  let text = '';
  const timer = setTimeout(() => fail(new Error(`Chrome did not start: ${text}`)), 15_000);
  chrome.stderr.on('data', (chunk) => {
    text += chunk;
    const match = text.match(/ws:\/\/\S+/);
    if (match) { clearTimeout(timer); done(match[0]); }
  });
});
const socket = new WebSocket(socketUrl);
await new Promise((done) => { socket.onopen = done; });
let nextId = 0;
const waiting = new Map();
const events = [];
socket.onmessage = ({ data }) => {
  const message = JSON.parse(data);
  if (!message.id) return events.push(message);
  const { done, fail } = waiting.get(message.id);
  waiting.delete(message.id);
  if (message.error) fail(new Error(message.error.message)); else done(message.result);
};
const cdp = (method, params = {}, sessionId) => new Promise((done, fail) => {
  waiting.set(++nextId, { done, fail });
  socket.send(JSON.stringify({ id: nextId, method, params, sessionId }));
});
async function until(check, what, ms = 3_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`Timed out waiting for ${what}`);
}
async function evaluate(session, expression, contextId) {
  const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, contextId }, session);
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
async function open(url) {
  const { targetId } = await cdp('Target.createTarget', { url });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  await cdp('Page.enable', {}, sessionId);
  await cdp('Runtime.enable', {}, sessionId);
  await until(() => evaluate(sessionId, 'document.readyState === "complete"'), `${url} to load`);
  await sleep(250);
  return { targetId, sessionId };
}
async function clickAt(session, x, y) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }, session);
  }
}
async function click(session, selector) {
  const [x, y] = await evaluate(session, `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await clickAt(session, x, y);
}
/** Reads the message through the debugger, which can see inside the closed shadow root. */
async function toast(session) {
  const { root: tree } = await cdp('DOM.getDocument', { depth: -1, pierce: true }, session);
  const children = (node) => [...(node.shadowRoots ?? []), ...(node.children ?? [])];
  const find = (node) => node.localName === 'intelicall-dialer-message' ? node : children(node).map(find).find(Boolean);
  const words = (node) => (node.nodeType === 3 ? node.nodeValue : children(node).map(words).join(' '));
  const host = find(tree);
  return host ? words(host) : '';
}
async function shot(session, name) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' }, session);
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'));
}
// Chrome reports the navigation whether or not an app is installed to take it.
const openedNormally = (session, since) => until(
  () => events.slice(since).some((e) => e.sessionId === session && /frame(Requested|Scheduled|StartedNavigating)/.test(e.method) && /^tel:/i.test(e.params.url)),
  'the link to open normally');

let failures = 0;
async function check(name, run) {
  calls.length = 0;
  reply = { status: 200, delay: 0 };
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL  ${name}\n      ${error.message.split('\n').slice(0, 6).join('\n      ')}`);
  }
}

try {
  const worker = async () => {
    // Chrome has built-in extensions with a background.js too, so check the name.
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(100)) {
      const { targetInfos } = await cdp('Target.getTargets');
      if (process.env.DEBUG) console.log(targetInfos.map((t) => `${t.type} ${t.url}`));
      for (const target of targetInfos.filter((t) => t.type === 'service_worker' && t.url.endsWith('/background.js'))) {
        const { sessionId } = await cdp('Target.attachToTarget', { targetId: target.targetId, flatten: true });
        const name = await evaluate(sessionId, 'globalThis.chrome?.runtime?.getManifest?.().name');
        if (name === 'InteliCall Dialer') return { sessionId, targetId: target.targetId, id: new URL(target.url).host };
      }
    }
    throw new Error('The extension did not load. Branded Chrome ignores --load-extension: set CHROME to Chrome for Testing or Chromium.');
  };
  const { id } = await worker();
  const popupUrl = `chrome-extension://${id}/html/popup.html`;
  const siteUrl = `http://127.0.0.1:${site.address().port}/`;
  const popup = (await open(popupUrl)).sessionId;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 340, height: 500, deviceScaleFactor: 1, mobile: false }, popup);
  // A fresh tab each time: once a tel: link has opened normally, Chrome's prompt can hold up that tab.
  let page;
  const newPage = async () => {
    page = (await open(siteUrl)).sessionId;
    await front(page);
  };
  const front = (session) => cdp('Page.bringToFront', {}, session);
  const text = (selector) => evaluate(popup, `document.querySelector(${JSON.stringify(selector)}).innerText`);
  const type = async (selector, value) => {
    await front(popup);
    await evaluate(popup, `(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select(); })()`);
    await cdp('Input.insertText', { text: value }, popup);
  };

  await check('not set up: the link opens normally and a message says why', async () => {
    await newPage();
    const since = events.length;
    await click(page, '#plain');
    await openedNormally(page, since);
    await until(async () => (await toast(page)).includes('isn’t connected'), 'the message');
    await shot(page, 'toast-setup');
    assert.equal(calls.length, 0);
  });
  await check('popup: a link for another site is refused', async () => {
    await front(popup);
    assert.equal(await text('#version'), `Version ${JSON.parse(readFileSync(join(root, 'manifest.json'))).version}`);
    await shot(popup, 'setup');
    await type('#link', 'https://example.com/call?k=1');
    await click(popup, '#save');
    await until(async () => (await text('#link-error')).includes('isn’t an InteliCall link'), 'the error');
    await shot(popup, 'setup-error');
  });
  await check('popup: a good link is saved and never shown again', async () => {
    await type('#link', LINK.replace('https://', ''));
    await click(popup, '#save');
    await until(async () => (await text('#state')) === 'Link saved', 'saving');
    assert.ok(!(await evaluate(popup, 'document.documentElement.outerHTML + [...document.querySelectorAll("input")].map(i => i.value)')).includes(KEY));
    await shot(popup, 'ready');
  });
  await check('a real click calls once, with digits only and no cookies or referrer', async () => {
    await newPage();
    await click(page, '#inner');
    await click(page, '#inner');
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
    await shot(page, 'toast-sent');
    assert.deepEqual(calls.map((c) => c.url), [new URL(`${LINK}01632960018`).pathname + new URL(`${LINK}01632960018`).search]);
    assert.equal(calls[0].headers.referer, undefined);
    assert.equal(calls[0].headers.cookie, undefined);
  });
  await check('+44 (0), links added later, shadow roots and iframes all work', async () => {
    const box = (selector) => evaluate(page, `(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return [r.x + 20, r.y + 20]; })()`);
    for (const selector of ['#intl', '#late', 'iframe', '#shadow']) {
      await clickAt(page, ...await box(selector));
      await sleep(150);
    }
    await until(() => calls.length === 4, 'four calls');
    assert.deepEqual(calls.map((c) => c.url.split('number=')[1]), ['01632960019', '01632960020', '01632960021', '01632960022']);
  });
  await check('a page cannot make the phone dial by itself', async () => {
    await evaluate(page, `document.querySelector('#late').href = 'tel:207'; document.querySelector('#late').click(); document.querySelector('#late').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`);
    await sleep(500);
    assert.equal(calls.length, 0);
  });
  await check('other links and undiallable numbers are left alone', async () => {
    await newPage();
    await click(page, '#web');
    await until(async () => (await evaluate(page, 'location.hash')) === '#here', 'the page link');
    const since = events.length;
    await click(page, '#bad');
    await openedNormally(page, since);
    assert.equal(calls.length, 0);
  });
  await check('content scripts cannot read storage or use popup actions', async () => {
    const context = events.findLast((e) => e.sessionId === page && e.method === 'Runtime.executionContextCreated' && e.params.context.origin === `chrome-extension://${id}` && e.params.context.auxData?.isDefault === false);
    assert.ok(context, 'content script context not found');
    for (const area of ['local', 'sync']) {
      const seen = await evaluate(page, `(async () => { try { return JSON.stringify(await chrome.storage.${area}.get()) } catch { return 'blocked' } })()`, context.params.context.id);
      assert.equal(seen, 'blocked');
    }
    const answer = await evaluate(page, `Promise.race([chrome.runtime.sendMessage({ type: 'remove' }).then((r) => r ?? 'ignored', () => 'ignored'), new Promise((r) => setTimeout(() => r('ignored'), 500))])`, context.params.context.id);
    assert.equal(answer, 'ignored');
  });
  for (const [status, words] of [[403, 'refused the request'], [500, 'had a problem']]) {
    await check(`an API error ${status} is reported`, async () => {
      await newPage();
      await evaluate(page, `document.querySelector('#plain').href = 'tel:01632960${status}'`);
      reply.status = status;
      await click(page, '#plain');
      await until(async () => (await toast(page)).includes(words), 'the message');
      if (status === 403) await shot(page, 'toast-refused');
      assert.equal(calls.length, 1);
    });
  }
  await check('double-clicking while a slow call is going out sends one request', async () => {
    await newPage();
    await evaluate(page, "document.querySelector('#late').href = 'tel:208'");
    reply.delay = 600;
    await click(page, '#late');
    await sleep(200);
    await click(page, '#late');
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
    assert.equal(calls.length, 1);
  });
  await check('switching links off opens them normally', async () => {
    await front(popup);
    await click(popup, '#links');
    await sleep(200);
    await newPage();
    const since = events.length;
    await click(page, '#plain');
    await openedNormally(page, since);
    assert.equal(calls.length, 0);
    await front(popup);
    await click(popup, '#links');
  });
  await check('popup: the keypad types a number and calls it', async () => {
    await evaluate(popup, `document.querySelector('#number').value = ''`);
    for (const key of '016329600239') await click(popup, `[data-key="${key}"]`);
    await click(popup, '[data-key="delete"]');
    assert.equal(await evaluate(popup, `document.querySelector('#number').value`), '01632960023');
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' }, popup);
    await until(async () => (await text('#state')) === 'Sent', 'the call');
    await shot(popup, 'sent');
    assert.deepEqual(calls.map((c) => c.url.split('number=')[1]), ['01632960023']);
  });
  await check('holding Enter through the cooldown sends only one call', async () => {
    await type('#number', '209');
    const enter = (autoRepeat) => cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, autoRepeat,
    }, popup);
    await enter(false);
    await until(() => calls.length === 1, 'first call');
    await sleep(2150);
    await enter(true);
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter' }, popup);
    await sleep(250);
    assert.equal(calls.length, 1);
  });
  await check('a redirect from InteliCall is followed, as the old version did', async () => {
    reply.status = 302;
    const result = await evaluate(popup, "chrome.runtime.sendMessage({type:'call', number:'201'})");
    assert.deepEqual(calls.map((c) => c.url.split('?')[0]), ['/call.php', '/redirected']);
    assert.equal(result.ok, true);
  });
  await check('a different call does not cancel repeat protection', async () => {
    for (const number of ['202', '203', '202']) {
      await evaluate(popup, `chrome.runtime.sendMessage({type:'call', number:'${number}'})`);
    }
    assert.equal(calls.length, 2);
  });
  await check('a worker restart keeps repeat protection', async () => {
    const call = () => evaluate(popup, "chrome.runtime.sendMessage({type:'call', number:'204'})");
    assert.ok((await call()).ok);
    const { targetId } = await worker();
    await cdp('Target.closeTarget', { targetId });
    await until(async () => !(await cdp('Target.getTargets')).targetInfos.some(t => t.targetId === targetId), 'worker stop');
    assert.equal((await call()).error, 'repeat');
    assert.equal(calls.length, 1);
  });
  await check('tel links are decoded once', async () => {
    await newPage();
    await evaluate(page, "document.querySelector('#plain').href = 'tel:%252B441632960018'");
    await click(page, '#plain');
    await sleep(350);
    assert.equal(calls.length, 0);
  });
  await check('editing the number discards an old call result', async () => {
    reply.delay = 450;
    await type('#number', '205');
    await click(popup, '#call');
    await until(() => calls.length === 1, 'first call');
    await type('#number', '206');
    await sleep(650);
    assert.equal(await text('#state'), 'Ready');
  });
  await check('Cancel clears the revealed draft from the hidden field', async () => {
    await click(popup, '#change');
    await until(() => evaluate(popup, '!setup.hidden'), 'the form');
    await type('#link', 'draft');
    await click(popup, '#reveal');
    await click(popup, '#cancel');
    assert.ok(await evaluate(popup, "link.value === '' && reveal.getAttribute('aria-pressed') === 'false'"));
  });
  const message = `document.querySelector('intelicall-dialer-message')`;
  await check('clicking a number while editing text does not call it', async () => {
    await newPage();
    await evaluate(page, `document.body.innerHTML = '<div contenteditable><a id=edit href="tel:211">Call</a></div>'`);
    await click(page, '#edit');
    await sleep(350);
    assert.equal(calls.length, 0, 'contenteditable');
    await evaluate(page, `document.body.innerHTML = '<a id=edit href="tel:211">Call</a>'; document.designMode = 'on'`);
    await click(page, '#edit');
    await sleep(350);
    assert.equal(calls.length, 0, 'designMode');
  });
  await check('links still work after a page rewrites itself', async () => {
    await newPage();
    await evaluate(page, `document.open(); document.write('<!doctype html><body><a id=w style="display:block;height:40px" href="tel:212">Call</a>'); document.close()`);
    await sleep(200);
    await click(page, '#w');
    await until(() => calls.length === 1, 'the call');
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
  });
  await check('page styles cannot hide the message', async () => {
    await newPage();
    await evaluate(page, `document.querySelector('#plain').href = 'tel:213'; document.body.insertAdjacentHTML('beforeend', '<style>:not(:defined) { display: none; visibility: hidden; opacity: 0 }</style>')`);
    await click(page, '#plain');
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
    assert.ok(await evaluate(page, `${message}.checkVisibility({ opacityProperty: true, visibilityProperty: true })`));
  });
  await check('the message stays above something the page opens during the call', async () => {
    await newPage();
    await evaluate(page, `document.querySelector('#plain').href = 'tel:214'; document.body.insertAdjacentHTML('beforeend', '<div id=cover popover=manual style="position:fixed;inset:0;width:100vw;height:100vh;margin:0">x</div>')`);
    reply.delay = 500;
    await click(page, '#plain');
    await until(async () => (await toast(page)).includes('Sending'), 'the first message');
    await evaluate(page, `document.querySelector('#cover').showPopover()`);
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
    assert.equal(await evaluate(page, `(() => { const r = ${message}.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).localName; })()`), 'intelicall-dialer-message');
  });
  await check('the message can be closed while a page dialog is open', async () => {
    await newPage();
    await evaluate(page, `document.body.insertAdjacentHTML('beforeend', '<dialog id=box><a id=boxed href="tel:215">Call</a></dialog>'); document.querySelector('#box').showModal()`);
    await click(page, '#boxed');
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
    const [x, y] = await evaluate(page, `(() => { const r = ${message}.getBoundingClientRect(); return [r.right - 26, r.top + 26]; })()`);
    await clickAt(page, x, y);
    await sleep(150);
    assert.equal(await toast(page), '');
  });
  await check('a dialog that closes does not take the result with it', async () => {
    await newPage();
    await evaluate(page, `document.body.insertAdjacentHTML('beforeend', '<dialog id=box><a id=boxed href="tel:216">Call</a></dialog>'); document.querySelector('#box').showModal()`);
    reply.delay = 500;
    await click(page, '#boxed');
    await until(async () => (await toast(page)).includes('Sending'), 'the first message');
    await evaluate(page, `document.querySelector('#box').close()`);
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
    assert.ok(await evaluate(page, `${message}.checkVisibility()`));
  });
  await check('links inside a picture file show a message too', async () => {
    page = (await open(`${siteUrl}svg`)).sessionId;
    await front(page);
    await clickAt(page, 50, 50);
    await until(() => calls.length === 1, 'the call');
    await until(async () => (await toast(page)).includes('Sent to your phone'), 'the message');
    await shot(page, 'toast-svg');
    assert.ok(await evaluate(page, `${message}.getBoundingClientRect().height > 20`), 'the message is drawn');
  });
  await check('popup: a failed settings check does not claim the link is missing', async () => {
    const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Page.enable', {}, sessionId);
    await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `if (globalThis.chrome?.runtime) chrome.runtime.sendMessage = () => Promise.reject(new Error('down'))` }, sessionId);
    await cdp('Page.navigate', { url: popupUrl }, sessionId);
    await until(() => evaluate(sessionId, `document.querySelector('#app')?.hidden === false`), 'the popup');
    assert.match(await evaluate(sessionId, `document.querySelector('.display').innerText`), /Something went wrong/);
    await cdp('Target.closeTarget', { targetId });
  });
  await check('popup: dark mode, change and remove', async () => {
    await front(popup);
    await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, popup);
    await shot(popup, 'dark');
    await click(popup, '#change');
    await until(() => evaluate(popup, '!setup.hidden'), 'the form');
    await shot(popup, 'dark-change');
    await click(popup, '#remove');
    await until(async () => (await text('#headline')) === 'Add your link', 'removal');
    assert.equal(await evaluate(popup, `chrome.storage.local.get('link').then((r) => r.link ?? null)`), null);
  });
  await check('sync arriving after startup migrates without a restart', async () => {
    await evaluate(popup, `chrome.storage.sync.set({url: ${JSON.stringify(LINK)}})`);
    await sleep(350);
    assert.ok(await evaluate(popup, "chrome.storage.local.get('link').then(r => !!r.link)"));
    assert.ok(await evaluate(popup, "chrome.storage.sync.get('url').then(r => !r.url)"));
  });
  await check('links saved by the old version move out of Google sync', async () => {
    const old = [
      [LINK.replace('https://', ''), { connected: true, broken: false, paused: false }, LINK],
      ['https://example.com/old?k=1', { connected: false, broken: true, paused: false }, 'https://example.com/old?k=1'],
      [null, { connected: false, broken: false, paused: false }, undefined],
    ];
    for (const [url, status, link] of old) {
      await evaluate(popup, `chrome.storage.local.clear().then(() => chrome.storage.sync.set({ url: ${JSON.stringify(url)} }))`);
      const { targetId } = await worker();
      await cdp('Target.closeTarget', { targetId });
      await until(async () => !(await cdp('Target.getTargets')).targetInfos.some((t) => t.targetId === targetId), 'the worker to stop');
      assert.deepEqual(await evaluate(popup, `chrome.runtime.sendMessage({ type: 'status' })`), status);
      const stored = await evaluate(popup, 'Promise.all([chrome.storage.local.get(), chrome.storage.sync.get()])');
      assert.equal(stored[0].link, link);
      assert.deepEqual(stored[1], {});
    }
  });
  await check('pages open during an update fall back to normal links', async () => {
    await newPage();
    const { sessionId } = await worker();
    await evaluate(sessionId, 'setTimeout(() => chrome.runtime.reload(), 50), true');
    await sleep(800);
    const since = events.length;
    await click(page, '#plain');
    await openedNormally(page, since);
    assert.equal(calls.length, 0);
  });
} finally {
  chrome.kill();
  api.close();
  api.closeAllConnections();
  site.close();
  await sleep(300);
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'All passed');
process.exit(failures ? 1 : 0);
