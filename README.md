# InteliCall Dialer

Chrome extension that makes your InteliCall phone dial when you click a phone number on a web page.

- Click any phone link (`tel:`), including links inside frames and ones the page adds later.
- Select a number that isn't a link, right-click it and choose **Call**.
- Open the extension to type a number on the keypad.

## Set up

1. Copy your phone API link from the InteliCall portal, under your extension.
2. Click the InteliCall Dialer icon, paste the link and choose **Save link**.
3. Refresh any pages you already had open.

## Try a test version

1. If you already have InteliCall Dialer, turn it off at `chrome://extensions`. With both on, each click could ring your phone twice.
2. Unzip the file you were sent and keep the folder somewhere permanent.
3. At `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and pick the folder.
4. Follow the set up steps above. The version number is at the bottom of the popup.

## How the API link is kept

The link contains your key, so anybody who has it can make your phone dial.

- It is stored on this computer only (`chrome.storage.local`), not in your Google account. Add it once on each computer.
- Only the extension's background worker uses it. Web pages and the script that runs on them can't read it, and the popup never shows it again after you save it.
- It is only ever sent to `intelicall.co.uk`, over https.
- Chrome does not encrypt extension storage, so someone with access to your computer account could still find it. If a link gets out, get a new key in the portal.

Links saved by version 0.0.0.2 or earlier are moved out of Google sync automatically.

See the [privacy policy](PRIVACY.md) for everything the extension stores and sends.

## Numbers

Numbers are sent as plain digits, the way you would dial them on a UK phone: `+44 (0)1632 960018` is sent as `01632960018`, and `+1 202 555 0123` as `0012025550123`. Extensions (`;ext=204`) are left off.

## Develop

Load this folder from `chrome://extensions` with Developer mode on. There is nothing to install or build.

```sh
npm test               # link and number handling
npm run test:browser   # the whole extension in a real Chrome, against a local mock API
npm run package        # dist/intelicall-dialer-<version>.zip for the Chrome Web Store
```

The browser test needs Chrome for Testing or Chromium (set `CHROME` to its path) and `openssl`. It blocks every host except the mock, so it never makes a real call.
