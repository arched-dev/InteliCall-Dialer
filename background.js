// The only part of the extension that reads the API link. The link contains the user's key, so it is
// never sent to a web page, a content script or the popup, and never logged.
import { parseLink, toDialString, findNumber, buildCallUrl } from './js/phone.js';

const TIMEOUT_MS = 15_000;
const REPEAT_MS = 2_000;
const MENU_ID = 'call-selection';

// Serialise short storage operations, never the network request itself.
let pending = Promise.resolve();
let prepared = false;
function withStorage(operation, migrate = false) {
  const result = pending.then(async () => {
    if (migrate) prepared = false;
    if (!prepared) {
      await prepareStorage();
      prepared = true;
    }
    return operation();
  });
  pending = result.catch(() => {}); // A failed operation must not poison the queue.
  return result;
}

withStorage(() => {});
chrome.storage.sync.onChanged.addListener((changes) => {
  if (changes.url?.newValue === undefined) return;
  withStorage(() => {}, true).then(showBadge).catch(() => {});
});

/** Keeps content scripts out of storage, and moves links saved by 0.0.0.2 and earlier out of sync. */
async function prepareStorage() {
  const accessLevel = 'TRUSTED_CONTEXTS';
  await Promise.all([
    chrome.storage.local.setAccessLevel({ accessLevel }),
    chrome.storage.sync.setAccessLevel({ accessLevel }),
  ]);
  const [{ url }, { link }] = await Promise.all([
    chrome.storage.sync.get('url'),
    chrome.storage.local.get('link'),
  ]);
  if (url === undefined) return;
  if (!link && typeof url === 'string' && url.trim()) {
    const parsed = parseLink(url);
    // Keep a link we can't use, so the popup can say it's wrong instead of looking brand new.
    await chrome.storage.local.set({ link: parsed.ok ? parsed.link : url });
  }
  await chrome.storage.sync.remove('url');
}

async function readSettings() {
  const { link, paused = false } = await withStorage(() => chrome.storage.local.get(['link', 'paused']));
  return { link: link ? parseLink(link) : null, paused };
}

/** What the popup may know: never the link itself. */
async function getStatus() {
  const { link, paused } = await readSettings();
  return { connected: Boolean(link?.ok), broken: Boolean(link && !link.ok), paused };
}

async function saveLink(input) {
  const parsed = parseLink(input);
  if (!parsed.ok) return parsed;
  await withStorage(() => chrome.storage.local.set({ link: parsed.link }));
  await showBadge();
  return { ok: true };
}

async function removeLink() {
  await withStorage(() => chrome.storage.local.remove('link'));
  await showBadge();
  return { ok: true };
}

async function setPaused(paused) {
  await withStorage(() => chrome.storage.local.set({ paused: Boolean(paused) }));
  return { ok: true };
}

// Keep only live reservations. A stopped worker may have sent a request without seeing its reply.
function updateCalls(update) {
  return withStorage(async () => {
    const { calls = {} } = await chrome.storage.session.get('calls');
    const now = Date.now();
    for (const [number, expiry] of Object.entries(calls)) {
      // An expiry too far ahead means the computer's clock has been put back.
      if (expiry <= now || expiry > now + TIMEOUT_MS + REPEAT_MS) delete calls[number];
    }
    const result = update(calls, now);
    await chrome.storage.session.set({ calls });
    return result;
  });
}

/**
 * Asks InteliCall to ring the user's phone. Every request places a real call, so it is never retried.
 * `onStart` runs once the request is definitely going out.
 */
async function dial(number, { fromPage = false, onStart } = {}) {
  const digits = toDialString(number);
  if (!digits) return { ok: false, error: 'number' };
  const { link, paused } = await readSettings();
  if (fromPage && paused) return { ok: false, error: 'paused' };
  if (!link?.ok) return { ok: false, error: 'setup' };
  const reserved = await updateCalls((calls, now) => {
    if (calls[digits]) return false;
    calls[digits] = now + TIMEOUT_MS + REPEAT_MS;
    return true;
  });
  if (!reserved) return { ok: false, error: 'repeat' };

  let sent = false;
  try {
    onStart?.();
    const response = await fetch(buildCallUrl(link.link, digits), {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) {
      sent = true;
      return { ok: true };
    }
    return { ok: false, error: [401, 403].includes(response.status) ? 'refused' : 'server' };
  } catch (error) {
    return { ok: false, error: error.name === 'TimeoutError' ? 'timeout' : 'network' };
  } finally {
    // If storage fails, leave the original reservation to expire without changing the call result.
    await updateCalls((calls, now) => {
      if (sent) calls[digits] = now + REPEAT_MS;
      else delete calls[digits];
    }).catch(() => {});
  }
}

/** Dials for a tab and reports progress in its top frame, so messages aren't clipped by small iframes. */
async function dialForTab(tabId, number, options) {
  const toast = (state) => chrome.tabs
    .sendMessage(tabId, { type: 'toast', state, number: (options?.label ?? number).slice(0, 40) }, { frameId: 0 })
    .then(() => true, () => false);

  const result = await dial(number, { ...options, onStart: () => toast('sending') });
  // These two stay quiet: the number opens the usual way, or the first click is already being handled.
  if (['paused', 'repeat'].includes(result.error)) return result;
  if (result.error === 'number' && options?.fromPage) return result;
  const shown = await toast(result.ok ? 'sent' : result.error);
  if (!shown) await flashBadge(result.ok);
  return result;
}

async function showBadge() {
  const { connected } = await getStatus();
  await chrome.action.setBadgeBackgroundColor({ color: '#9C2727' });
  await chrome.action.setBadgeText({ text: connected ? '' : '!' });
  await chrome.action.setTitle({
    title: connected ? 'InteliCall Dialer' : 'InteliCall Dialer: add your API link',
  });
}

/** For pages that can't show a message, such as PDFs. */
async function flashBadge(ok) {
  await chrome.action.setBadgeBackgroundColor({ color: ok ? '#1C7747' : '#9C2727' });
  await chrome.action.setBadgeText({ text: ok ? '✓' : '!' });
  setTimeout(showBadge, 4_000);
}

async function openSettings() {
  try {
    await chrome.action.openPopup();
  } catch {
    await chrome.tabs.create({ url: chrome.runtime.getURL('html/popup.html') });
  }
  return { ok: true };
}

const popupActions = {
  status: () => getStatus(),
  save: ({ link }) => saveLink(link),
  remove: () => removeLink(),
  pause: ({ paused }) => setPaused(paused),
  call: ({ number }) => dial(number),
};

const pageActions = {
  dial: ({ number, label }, sender) => dialForTab(sender.tab.id, number, { fromPage: true, label }),
  settings: () => openSettings(),
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  const fromPopup = sender.origin === self.location.origin;
  const actions = fromPopup ? popupActions : pageActions;
  if (!Object.hasOwn(actions, message?.type)) return false;
  if (message.type === 'dial' && (typeof message.number !== 'string' || !sender.tab)) return false;
  actions[message.type](message, sender).then(sendResponse, () => sendResponse({ ok: false, error: 'internal' }));
  return true;
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab) return;
  const number = findNumber(info.selectionText) ?? toDialString(info.selectionText);
  dialForTab(tab.id, number ?? '');
});

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: MENU_ID, title: 'Call “%s” on your InteliCall phone', contexts: ['selection'] });
  await showBadge();
});
chrome.runtime.onStartup.addListener(showBadge);
