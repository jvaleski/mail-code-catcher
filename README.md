# Mail Code Catcher

Chrome extension. When a site asks for an emailed sign-in code, it reads the code from your open
Gmail tab, checks the sender against the site you are on, copies it, and shows a toast saying who
sent it and when.

## Install

1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** and pick this folder.
3. Keep a Gmail tab open (the inbox view gives the best coverage).

## Use

- It starts watching Gmail by itself when the page you are on shows a code field, and stops after 3 minutes.
- To start it by hand: click the toolbar icon and **Check now**, or press `Alt+Shift+C`.
- Toolbar badge: `…` watching, `✓` copied, `!` found but not copied.

## What gets copied automatically

| Sender vs. site | Result |
| --- | --- |
| Same domain, a known same-service pair (e.g. `dtdg.co` / `datadoghq.com`), or a pair you trusted | Copied. Green toast. |
| Names look related but domains differ | Not copied. Amber toast; one click copies, a second button also trusts the pair for next time. |
| No relation, a lookalike domain, or an imitation (`github-login.com`) | Not copied. Red toast; "Copy anyway" is still there. |

Until you click, the code itself is not put into a page whose sender did not check out.
Only emails received in the last 10 minutes are considered, and only ones that arrived around or
after the page asked are shown as a toast.

## How it reads Gmail

No OAuth. It runs a script in your Gmail tab that reads (1) Gmail's inbox Atom feed and (2) the
inbox rows on screen. If the code is not in the preview text it tries Gmail's print view of that
message. Nothing leaves the browser; found codes live in session storage and are gone when Chrome
closes. The popup's **Gmail connection** section shows which of these sources is working.

## Limits

- Top frame only: a code field inside a cross-origin iframe is not detected (use **Check now**).
- Magic links are not handled, only codes.
- Gmail row parsing depends on Gmail's markup and an English date format.

## Tests

`npm test` covers code extraction and sender/site matching.
