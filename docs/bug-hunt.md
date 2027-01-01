# Bugify report — InteliCall Dialer, 1 January 2027

## Summary

The uncommitted MV3 rewrite had 14 reproducible failures. The most serious could issue extra requests, hand a call to a second dialler or send the wrong digits. All calls used mocks.

## Baseline

Six Node tests and 16 browser checks passed before edits. No lint script exists. The release script built the 11-file archive in a private copy inside this checkout. The new tests below deliberately failed before repairs. Line numbers refer to the supplied rewrite.

## Findings

Run N with `npm test` and B with `npm run test:browser`. Each reproduction names its test by a unique phrase. B uses the local HTTPS fixture and Chrome host mapping.

### BUG-01 — Redirect repeats a request (critical, trivial)

- **File** background.js 83–89
- **Problem** The default redirect policy on `fetch` follows Location.
- **Reproduction** B "a redirect" returned 302 then 200 and recorded two requests instead of one.
- **Impact** A second endpoint receives a request and the popup reports success.
- **Fix direction** Reject redirects at fetch, with no retry.

### BUG-02 — Interleaved calls defeat repeat protection (major, moderate)

- **File** background.js 90–92
- **Problem** `lastSent.clear()` forgets every other number.
- **Reproduction** B "a different call" sent 202, 203, 202 within two seconds. Three requests instead of two.
- **Impact** A second ring for 202.
- **Fix direction** Expire entries individually.

### BUG-03 — Restart loses repeat protection (major, complex)

- **File** background.js 10–11, 76–99
- **Problem** Both `inFlight` and `lastSent` live only in worker memory.
- **Reproduction** B "a worker restart" calls 204, stops the worker and calls again immediately. The second response had no repeat error.
- **Impact** The same number can ring again.
- **Fix direction** Reserve each number in session storage before dispatch and retain the successful cooldown across worker starts. Serialise competing checks.

### BUG-04 — Double decoding changes the destination (major, moderate)

- **File** js/content.js 45–59 and js/phone.js 42–44
- **Problem** Both `readable` and `toDialString` decode escapes.
- **Reproduction** B "decoded once" clicked a double-escaped plus (%252B). One request instead of zero.
- **Impact** Malformed input becomes a diallable number.
- **Fix direction** Pass the original href and decode only for display and independently in the parser.

### BUG-05 — Old result labels a new number (major, moderate)

- **File** html/popup.js 73–94
- **Problem** The continuation after `await send` overwrites subsequent edits.
- **Reproduction** B "editing the number" changes 205 to 206 during a delayed call. Sent appeared instead of Ready.
- **Impact** The user sees confirmation for a number they never called.
- **Fix direction** Invalidate pending display updates on edits and view changes.

### BUG-06 — Cancel retains a revealed link (minor, trivial)

- **File** html/popup.js 27–32, 105
- **Problem** `showDialler()` hides a draft without clearing or masking it.
- **Reproduction** B "Cancel clears" types a draft, selects Show then Cancel. The empty, masked field assertion failed.
- **Impact** Discarded text remains in the popup and the Show button stays pressed.
- **Fix direction** Clear and mask on leaving setup.

### BUG-07 — Late sync misses migration (major, complex)

- **File** background.js 9–31
- **Problem** `prepareStorage()` runs only at startup.
- **Reproduction** B "sync arriving" adds the legacy value to a running worker. Local storage still lacked a link after 350 ms.
- **Impact** Setup is unavailable and the old value remains in sync.
- **Fix direction** Handle changes to the legacy entry, serialise with settings writes and preserve existing local links.

### BUG-08 — A temporary storage error sticks (major, complex)

- **File** background.js 9–35
- **Problem** A rejected `ready` promise is reused.
- **Reproduction** N tests/worker.test.js "transient migration" restores sync reads after one error. The second status still had undefined connected instead of false.
- **Impact** Settings and calls fail until the worker dies.
- **Fix direction** Allow the next operation to initialise again while keeping access restrictions mandatory.

### BUG-09 — Missing reply triggers another dialler (major, complex)

- **File** js/content.js 44–50
- **Problem** `!result` does not establish that a request was never sent.
- **Reproduction** N tests/worker.test.js "losing the reply" simulates a rejected response after dispatch. One native click instead of zero.
- **Impact** A second dialler can open for an already dispatched call.
- **Fix direction** Avoid replay on an ambiguous outcome. Preserve native behaviour when disconnected before the click or explicitly paused, unconfigured or undiallable.

### BUG-10 — Selection drops the area code (major, moderate)

- **File** js/phone.js 73–75
- **Problem** The selection pattern excludes slash although the parser accepts it.
- **Reproduction** N tests/phone.test.js "slash-separated" returned 960018 for 01632/960018 instead of 01632960018.
- **Impact** Wrong destination.
- **Fix direction** Keep the slash as a separator within a number.

### BUG-11 — Selection combines lines (major, moderate)

- **File** js/phone.js 73–75
- **Problem** Greedy `\s` spans lines.
- **Reproduction** N tests/phone.test.js "next line" selected two numbers. The combined result parsed as null instead of 01632960018.
- **Impact** A call is lost or shorter numbers are joined.
- **Fix direction** Keep matches on one line.

### BUG-12 — Bare international prefix accepted (minor, moderate)

- **File** js/phone.js 58–68
- **Problem** The length check counts the access prefix as a number.
- **Reproduction** N tests/phone.test.js "prefix alone" produced 00 instead of null.
- **Impact** An incomplete international number is sent.
- **Fix direction** Reject empty international destinations and zero country prefixes while preserving valid conversions.

### BUG-13 — Incomplete release reported as successful (major, trivial)

- **File** scripts/package.sh 8–10
- **Problem** `zip -q -X` silently skips missing inputs.
- **Reproduction** N tests/package.test.js omits the 128px icon. The script exited 0 instead of failing.
- **Impact** A broken archive can be distributed.
- **Fix direction** Require every named input and keep the explicit list.

### BUG-14 — Holding Enter repeats the call (major, trivial)

- **File** html/popup.js 75–77
- **Problem** The number field calls `requestSubmit()` on every Enter keydown including repeats.
- **Reproduction** B "holding Enter" sends a first keydown then an auto-repeat after 2150 ms. Two requests instead of one.
- **Impact** One long key press rings the phone twice.
- **Fix direction** Ignore repeated keydowns and retain the initial keyboard action.

## Unconfirmed suspicions

The existing browser checks found no automatic call from synthetic clicks and no access to either storage area or popup removal from the tested content script. These checks cover a running worker. They do not prove isolation at every instant of browser startup.

## Changes after review

- **BUG-01 was reversed.** The old extension followed redirects, and nobody outside InteliCall knows whether the real API uses them. Rejecting them could stop every call. Redirects are followed again, and the test now checks that.
- **BUG-09 was extended.** A lost reply or internal error left a click with no visible result. The page now says something went wrong and to check the phone.
- **BUG-10 was narrowed.** A slash joins digits only when it touches them, so "01632 960018 / 01632 960019" still gives the first number.

## Results at the end of the hunt

All 14 findings are fixed in the working tree. All 12 Node tests and 24 browser checks passed, including every original check. A separate package build contained exactly 11 expected files, each byte-identical to the working copy. The existing distribution archive was left untouched.

| ID | Fixer | Before → after |
|---|---|---|
| 01 | Lead | Two requests → one. Fetch rejects redirects. |
| 02 | Lead | Three requests → two. Each number expires independently. |
| 03 | Lead | Second call accepted → repeat rejected after worker restart. |
| 04 | Lead | One request → zero. Only the raw href goes through the number parser. |
| 05 | Popup agent | Sent → Ready. Edits and view changes invalidate earlier results. |
| 06 | Popup agent | Revealed draft retained → empty field with Show reset. |
| 07 | Lead | No local link → migrated and cleared from sync while running. |
| 08 | Lead | Repeated internal error → normal status after storage recovered. |
| 09 | Lead | One extra native click → zero on a lost reply. |
| 10 | Phone agent | 960018 → 01632960018. Slash stays inside the selection. |
| 11 | Phone agent | No valid number → first line only. |
| 12 | Phone agent | 00 accepted → incomplete prefix rejected. |
| 13 | Packaging agent | Exit 0 → non-zero for missing icon. All listed files are required. |
| 14 | Popup agent | Two requests → one. Auto-repeat is ignored. |

### Verification notes

The first repaired run suppressed the 403 test call because it reused a number successfully called within two seconds. The synthetic-click, HTTP error and slow-click fixtures now use independent numbers so repeat protection cannot mask their behaviour. Assertions were retained. The final browser suite also ran against the preserved original source and reproduced all eight new failures there. The other six reproductions failed in Node before their fixes. Test checksums were checked after the fixes.

The extension serialises storage operations and reserves a number in trusted session storage before sending. On success the reservation lasts two seconds. If the worker disappears before recording the outcome, the original reservation can block the same number for up to 17 seconds from dispatch. Expired entries are pruned on subsequent call updates or cleared at browser session end. A lost response cannot establish whether the phone rang, so the extension avoids a second native hand-off. No automatic retries were added.

Chrome tested local fixtures only. The restart test stopped the worker after a successful response. A worker dying during network dispatch was not directly observed. The lost-reply and temporary storage failures were injected in Node. Late sync was simulated through Chrome storage on one profile. Real account sync, real phone delivery and screen-reader announcements were not tested. Keyboard entry, cancellation and the Show button's pressed state were checked in Chrome.
