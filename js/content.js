// Sends clicks on phone links to the background worker, and shows what happened.
// It never sees the API link: that stays in the worker.
(() => {
  const SHOW_MS = { sent: 5_000, sending: 20_000 };
  const ERROR_MS = 12_000;

  const messages = {
    sending: (number) => [number, 'Sending to your phone'],
    sent: (number) => [number, 'Sent to your phone'],
    number: () => ['Call not sent', 'That doesn’t look like a phone number.'],
    setup: () => ['InteliCall isn’t connected', 'Add your API link to call from your InteliCall phone.', 'Add your link'],
    refused: () => ['Call not sent', 'InteliCall refused the request. Your API link may be out of date.', 'Open settings'],
    server: () => ['Call not sent', 'InteliCall had a problem. Try again in a minute.'],
    timeout: () => ['No answer from InteliCall', 'Check whether your phone is ringing before you try again.'],
    unknown: () => ['Something went wrong', 'Check whether your phone is ringing before you try again.'],
    network: () => ['Call not sent', 'InteliCall couldn’t be reached. Check your connection, then try again.'],
  };

  // Plain createElement doesn't make HTML elements in SVG and XML files.
  const html = (tag) => document.createElementNS('http://www.w3.org/1999/xhtml', tag);

  const connected = () => Boolean(globalThis.chrome?.runtime?.id);

  function findPhoneLink(event) {
    for (const node of event.composedPath()) {
      if (!(node instanceof Element) || !node.matches('a, area')) continue;
      // While you're editing, a click on a link moves the cursor. Chrome doesn't open it, so don't dial it.
      if (node.isContentEditable || document.designMode === 'on') return null;
      const href = (node.getAttribute('href') ?? node.getAttribute('xlink:href') ?? '').trim();
      return /^tel:/i.test(href) ? href : null;
    }
    return null;
  }

  /** Opens the link as if the extension weren't here. Our listener ignores it because it isn't a real click. */
  function openNormally(href) {
    const link = html('a');
    link.href = href;
    link.click();
  }

  async function onClick(event) {
    // Only a real click may place a call. Without this, any page could make the phone dial by itself.
    if (!event.isTrusted || event.button !== 0 || !connected()) return;
    const href = findPhoneLink(event);
    if (!href) return;
    event.preventDefault();

    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'dial', number: href, label: readable(href) });
    } catch {
      // A lost reply does not mean the request was never sent, so don't open the link as well.
    }
    if (!result || result.error === 'internal') {
      showToast('unknown');
      return;
    }
    if (['number', 'paused', 'setup'].includes(result.error)) openNormally(href);
  }

  function readable(href) {
    const number = href.replace(/^tel:(\/\/)?/i, '');
    try {
      return decodeURIComponent(number);
    } catch {
      return number;
    }
  }

  const css = `
    /* !important here beats the page's own styles, even its !important ones. */
    :host { all: initial !important; position: fixed !important; inset: 12px 12px auto auto !important;
      width: min(360px, calc(100vw - 24px)) !important; z-index: 2147483647 !important; }
    .toast { display: flex; gap: 12px; padding: 12px 14px; border: 4px solid #E3E6E2; border-radius: 8px;
      background: #1F6070; color: #EAF7F4; box-shadow: 0 6px 22px rgb(10 30 30 / .32);
      font: 13px/19px system-ui, "Segoe UI", Roboto, sans-serif; text-align: left; }
    .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .title { font-size: 17px; line-height: 23px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .detail { color: #BFE0DC; }
    button { all: unset; cursor: pointer; border-radius: 3px; }
    button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .action { margin-top: 4px; text-decoration: underline; text-underline-offset: 2px; }
    .close { width: 24px; height: 24px; margin: -2px -4px 0 0; flex: none; text-align: center; font-size: 20px; line-height: 24px; }
    @media (prefers-color-scheme: dark) { .toast { border-color: #262C2D; background: #154A57; } }
    @media (prefers-reduced-motion: no-preference) {
      .toast { animation: drop .18s ease-out; }
      @keyframes drop { from { transform: translateY(-12px); opacity: 0; } }
    }`;

  let host = null;
  let parts = null;
  let timer = 0;

  function hideToast() {
    clearTimeout(timer);
    host?.remove();
    host = parts = null;
  }

  function createToast(parent) {
    host = html('intelicall-dialer-message');
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];

    const make = (tag, className, parent) => {
      const element = html(tag);
      element.className = className;
      parent.append(element);
      return element;
    };
    const toast = make('div', 'toast', root);
    const text = make('div', 'text', toast);
    const live = make('div', 'live', text);
    live.setAttribute('role', 'status');
    parts = {
      title: make('div', 'title', live),
      detail: make('div', 'detail', live),
      action: make('button', 'action', text),
    };
    parts.action.type = 'button';
    parts.action.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      hideToast();
      if (connected()) chrome.runtime.sendMessage({ type: 'settings' }).catch(() => {});
    });
    const close = make('button', 'close', toast);
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', hideToast);

    parent.append(host);
    host.popover = 'manual';
  }

  function showToast(state, number) {
    if (!Object.hasOwn(messages, state)) return;
    // Everything outside an open modal dialog ignores clicks, so the message has to go inside it.
    const parent = [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.documentElement;
    if (host?.parentNode !== parent) {
      hideToast();
      createToast(parent);
    }
    // The top layer keeps the message above the page. Showing it again puts it above anything opened since.
    if (host.matches(':popover-open')) host.hidePopover();
    host.showPopover();
    const [title, detail, action = ''] = messages[state](number);
    parts.title.textContent = title;
    parts.detail.textContent = detail;
    parts.action.textContent = action;
    parts.action.hidden = !action;
    parts.action.style.display = action ? 'inline-block' : 'none';
    clearTimeout(timer);
    timer = setTimeout(hideToast, SHOW_MS[state] ?? ERROR_MS);
  }

  const listen = () => window.addEventListener('click', onClick, { capture: true });
  listen();
  // document.open() removes every listener, and some pages and embedded frames build themselves with it.
  // Adding the same listener twice does nothing, so this is safe to repeat.
  new MutationObserver(listen).observe(document, { childList: true });

  if (window === window.top) {
    chrome.runtime.onMessage.addListener((message) => {
      if (message?.type === 'toast') showToast(message.state, String(message.number ?? ''));
    });
  }
})();
