// Pure helpers for API links and phone numbers. No Chrome APIs, so `npm test` can run them in Node.

const API_DOMAIN = 'intelicall.co.uk';
const MIN_DIGITS = 2;
const MAX_DIGITS = 18;

/**
 * Checks a pasted API link and returns it ready to have a number added to the end.
 * @returns {{ok: true, link: string, host: string} | {ok: false, error: 'empty'|'format'|'host'|'incomplete'}}
 */
export function parseLink(input) {
  let text = String(input ?? '').trim().replace(/^["'<]+|["'>]+$/g, '').trim();
  if (!text) return { ok: false, error: 'empty' };
  if (/\s/.test(text)) return { ok: false, error: 'format' };

  // Version 0.0.0.2 and earlier stored links without a scheme and always called them over https.
  text = /^https?:\/\//i.test(text) ? text.replace(/^http:/i, 'https:') : `https://${text}`;

  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'format' };
  }
  if (url.username || url.password || url.port) return { ok: false, error: 'format' };
  if (url.hostname !== API_DOMAIN && !url.hostname.endsWith(`.${API_DOMAIN}`)) {
    return { ok: false, error: 'host' };
  }
  url.hash = '';
  // Without a query there is no key in the link, so it can't ring anybody's phone.
  if (url.search.length < 2) return { ok: false, error: 'incomplete' };
  return { ok: true, link: url.href, host: url.hostname };
}

/**
 * Turns a tel: link or typed number into the digits you would press on a UK phone.
 * +44 becomes 0 and any other + becomes 00, because a raw "+" in a web address is read as a space.
 * @returns {string|null} digits only, or null when it isn't a number we can dial
 */
export function toDialString(input) {
  let text = String(input ?? '').trim().replace(/^tel:(\/\/)?/i, '');
  try {
    text = decodeURIComponent(text);
  } catch {
    return null;
  }
  text = text.normalize('NFKC').replace(/\p{Cf}/gu, '').trim();

  // Anything from the first letter, comma or semicolon is an extension or a pause, not the number.
  text = text.split(/[;,\p{L}]/u)[0];
  if (!/^[+\d\s().\-\u2010-\u2015\u2212/]*$/u.test(text)) return null;

  const international = /^[\s(]*\+/.test(text);
  if (text.lastIndexOf('+') > text.indexOf('+')) return null;
  if (text.includes('+') && !international) return null;

  let digits = text.replace(/\D/g, '');
  const afterPrefix = international ? digits : digits.startsWith('00') ? digits.slice(2) : null;
  if (afterPrefix !== null) {
    if (!afterPrefix || afterPrefix.startsWith('0')) return null;
    if (afterPrefix.startsWith('44')) {
      digits = `0${afterPrefix.slice(2).replace(/^0/, '')}`;
    } else {
      // "+33 (0)1 …": the bracketed zero is only dialled inside the country.
      const withoutTrunk = text.replace(/\(\s*0\s*\)/, '').replace(/\D/g, '');
      digits = international ? `00${withoutTrunk}` : withoutTrunk;
    }
  }
  return digits.length >= MIN_DIGITS && digits.length <= MAX_DIGITS ? digits : null;
}

/** Finds the first phone number in some selected text. */
export function findNumber(text) {
  const clean = String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '');
  const match = clean.match(/(?:\(?\+[ \t]*)?\(?\d(?:[\d \t().\-\u2010-\u2015\u2212]|(?<=\d)\/(?=\d)){4,}\d/u);
  return match ? match[0].trim() : null;
}

export function buildCallUrl(link, digits) {
  return `${link}${encodeURIComponent(digits)}`;
}
