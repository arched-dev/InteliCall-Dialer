const $ = (id) => document.getElementById(id);
const READY = 'Calls go to your InteliCall phone';
let diallerRevision = 0;

const linkErrors = {
  empty: 'Paste your API link first.',
  format: 'That isn’t a complete web link. Copy it from the portal again.',
  host: 'That isn’t an InteliCall link. Copy it from the portal again.',
  incomplete: 'Part of that link is missing. Copy the whole link from the portal.',
};
const callErrors = {
  number: ['Check the number', 'That doesn’t look like a phone number'],
  repeat: ['Already sent', 'Your phone is dealing with this number'],
  refused: ['Call not sent', 'InteliCall refused it. Your link may be out of date'],
  server: ['Call not sent', 'InteliCall had a problem. Try again in a minute'],
  timeout: ['No answer from InteliCall', 'Check if your phone is ringing before trying again'],
  network: ['Call not sent', 'InteliCall couldn’t be reached. Check your connection'],
};
const failed = ['Something went wrong', 'Close this and open it again'];

const send = (message) => chrome.runtime.sendMessage(message).catch(() => ({ ok: false, error: 'internal' }));

function display(state, detail) {
  $('state').textContent = state;
  $('detail').textContent = detail;
}

function showDialler(state = 'Ready', detail = READY) {
  $('setup').hidden = $('headline').hidden = true;
  $('link').value = '';
  setRevealed(false);
  $('dialler').hidden = $('number').hidden = false;
  display(state, detail);
  $('number').focus();
}

function showSetup({ connected, broken, error }) {
  diallerRevision++;
  $('dialler').hidden = $('number').hidden = true;
  if (error) {
    // Don't say the link is missing when it couldn't be checked.
    $('setup').hidden = $('headline').hidden = true;
    display(...failed);
    return;
  }
  $('setup').hidden = $('headline').hidden = false;
  $('headline').textContent = connected ? 'Change your link' : 'Add your link';
  $('manage').hidden = !connected && !broken;
  $('cancel').hidden = !connected;
  $('link').value = '';
  setLinkError('');
  setRevealed(false);
  if (connected) display('Connected', 'Your current link stays until you save a new one');
  else if (broken) display('Saved link doesn’t work', 'Paste it again from the portal');
  else display('Not connected', 'Then phone links on web pages dial your phone');
  $('link').focus();
}

function setLinkError(text) {
  $('link-error').textContent = text;
  $('link').setAttribute('aria-invalid', String(Boolean(text)));
}

function setRevealed(revealed) {
  $('link').classList.toggle('secret', !revealed);
  $('reveal').textContent = revealed ? 'Hide' : 'Show';
  $('reveal').setAttribute('aria-pressed', String(revealed));
}

$('dialler').addEventListener('click', (event) => {
  const key = event.target.closest('[data-key]')?.dataset.key;
  if (!key) return;
  const input = $('number');
  const { selectionStart: start, selectionEnd: end } = input;
  if (key !== 'delete') input.setRangeText(key, start, end, 'end');
  else if (start !== end) input.setRangeText('', start, end, 'end');
  else if (start > 0) input.setRangeText('', start - 1, start, 'end');
  input.dispatchEvent(new Event('input'));
  // After a mouse click, Enter should call rather than press the same key again.
  if (event.detail > 0) input.focus();
});

$('number').addEventListener('input', () => {
  diallerRevision++;
  display('Ready', READY);
});
// The input sits in the display, outside the form, so Enter needs passing on.
$('number').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.repeat && !event.isComposing) $('dialler').requestSubmit();
});

$('dialler').addEventListener('submit', async (event) => {
  event.preventDefault();
  if ($('call').disabled) return;
  const number = $('number').value.trim();
  if (!number) {
    display('Ready', 'Enter a number first');
    $('number').focus();
    return;
  }
  $('call').disabled = true;
  display('Calling', 'Sending to your phone');
  const revision = diallerRevision;
  const result = await send({ type: 'call', number });
  const settings = result.error === 'setup' ? await send({ type: 'status' }) : null;
  $('call').disabled = false;
  if (revision !== diallerRevision) return;
  if (settings) showSetup(settings);
  else display(...(result.ok ? ['Sent', 'Sent to your phone'] : callErrors[result.error] ?? failed));
});

$('links').addEventListener('change', async (event) => {
  const on = event.target.checked;
  const result = await send({ type: 'pause', paused: !on });
  if (!result.ok) {
    event.target.checked = !on;
    display(...failed);
  }
});

$('change').addEventListener('click', async () => showSetup(await send({ type: 'status' })));
$('cancel').addEventListener('click', () => showDialler());
$('link').addEventListener('input', () => setLinkError(''));
$('reveal').addEventListener('click', () => {
  setRevealed($('link').classList.contains('secret'));
  $('link').focus();
});

$('setup').addEventListener('submit', async (event) => {
  event.preventDefault();
  const result = await send({ type: 'save', link: $('link').value });
  if (result.ok) {
    showDialler('Link saved', 'Refresh any pages you already had open');
  } else {
    setLinkError(linkErrors[result.error] ?? 'The link couldn’t be saved. Try again.');
    $('link').focus();
  }
});

$('remove').addEventListener('click', async () => {
  const result = await send({ type: 'remove' });
  if (result.ok) showSetup({ connected: false, broken: false });
  else setLinkError('The link couldn’t be removed. Try again.');
});

$('version').textContent = `Version ${chrome.runtime.getManifest().version}`;

const status = await send({ type: 'status' });
$('app').hidden = false;
$('links').checked = !status.paused;
if (status.connected) showDialler();
else showSetup(status);
