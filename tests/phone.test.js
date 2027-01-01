import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLink, toDialString, findNumber, buildCallUrl } from '../js/phone.js';

const LINK = 'https://api.intelicall.co.uk/call.php?key_ext=TEST&number=';

test('links: accepted forms all become the same https link', () => {
  for (const input of [
    LINK, ` ${LINK}\n`, `"${LINK}"`, `<${LINK}>`,
    LINK.replace('https://', ''), LINK.replace('https:', 'http:'), LINK.replace('https:', 'HTTPS:'), `${LINK}#top`,
  ]) assert.deepEqual(parseLink(input), { ok: true, link: LINK, host: 'api.intelicall.co.uk' }, input);
});

test('links: rejected with a reason', () => {
  const cases = {
    '': 'empty', '   ': 'empty', 'not a link': 'format', 'javascript:alert(1)': 'format',
    'https://user:pass@api.intelicall.co.uk/call.php?k=1': 'format',
    'https://api.intelicall.co.uk:8443/call.php?k=1': 'format',
    'https://example.com/call.php?k=1': 'host',
    'https://intelicall.co.uk.example.com/?k=1': 'host',
    'https://evilintelicall.co.uk/?k=1': 'host',
    'https://api.intelicall.co.uk/': 'incomplete', 'https://api.intelicall.co.uk/call.php?': 'incomplete',
  };
  for (const [input, error] of Object.entries(cases)) assert.deepEqual(parseLink(input), { ok: false, error }, input);
  assert.equal(parseLink(null).error, 'empty');
});

test('numbers: dialled the way a UK phone would', () => {
  const cases = {
    'tel:01632960018': '01632960018', 'TEL:01632 960 018': '01632960018', 'tel://01632960018': '01632960018',
    'tel:01632%20960%20018': '01632960018', 'tel:(01632)960-018': '01632960018',
    'tel:+441632960018': '01632960018', 'tel:%2B441632960018': '01632960018',
    'tel:+44(0)1632960018': '01632960018', '+44 (0) 1632 960018': '01632960018', '(+44) 1632 960018': '01632960018',
    '00441632960018': '01632960018', '0044 (0)1632 960018': '01632960018',
    'tel:+12025550123': '0012025550123', '+33 (0)1 23 45 67 89': '0033123456789', '0033 (0)1 23 45 67 89': '0033123456789',
    'tel:01632960018;ext=204': '01632960018', '01632960018,,204': '01632960018', '01632 960018 ext. 204': '01632960018',
    '01632\u2011960\u2011018': '01632960018', '\u202a01632960018\u202c': '01632960018', '204': '204',
  };
  for (const [input, digits] of Object.entries(cases)) assert.equal(toDialString(input), digits, input);
});

test('numbers: anything undiallable is null', () => {
  for (const input of ['', 'tel:', 'tel:hello', 'tel:%E0%A4%A', 'tel:*21*01632960018#', 'tel:1', 'tel:0163+2960018',
    'tel:++441632960018', 'tel:1234567890123456789', 'tel:01632&key=1', null]) {
    assert.equal(toDialString(input), null, String(input));
  }
});

test('finds a number in selected text', () => {
  assert.equal(toDialString(findNumber('Call us on +44 (0)1632 960 018 today')), '01632960018');
  assert.equal(toDialString(findNumber('Tel: (01632) 960018')), '01632960018');
  assert.equal(findNumber('Order 1234'), null);
  assert.equal(findNumber('no number'), null);
});

test('the number goes on the very end of the link', () => {
  assert.equal(buildCallUrl(LINK, '01632960018'), `${LINK}01632960018`);
});

test('selection keeps slash-separated parts of a number', () => {
  assert.equal(toDialString(findNumber('Tel: 01632/960018')), '01632960018');
  assert.equal(toDialString(findNumber('01632 960018 / 01632 960019')), '01632960018');
});

test('selection stops at the next line of numbers', () => {
  assert.equal(toDialString(findNumber('01632960018\n01632960019')), '01632960018');
});

test('an international prefix alone cannot be dialled', () => {
  for (const value of ['00', '+00', '+0']) assert.equal(toDialString(value), null);
});

test('a number spelled with letters is not cut short', () => {
  for (const value of ['tel:1-800-FLOWERS', '0800 FLOWERS', 'tel:0800-CALL-NOW', '1234 orders']) assert.equal(toDialString(value), null, value);
  for (const value of ['204 ext 5', '204x5', '01632 960018 (office)', '01632960018p204']) assert.ok(toDialString(value), value);
});

test('selection with two numbers side by side gives the first', () => {
  for (const value of ['01632960018 01632960019', '01632 960018 01632 960019', '01632 960018 - 01632 960019', '+44 1632 960018 01632 960019']) {
    assert.equal(toDialString(findNumber(value)), '01632960018', value);
  }
});

test('a UK number written with 44 but no plus is dialled as a UK number', () => {
  assert.equal(toDialString('tel:441632960018'), '01632960018');
  assert.equal(toDialString('44 (0)1632 960018'), '01632960018');
  assert.equal(toDialString('4416'), '4416');
});
