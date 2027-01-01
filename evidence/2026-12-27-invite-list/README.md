# The invite list moves to the admin page

Issue: #353. Everything here ran on December 27, 2026 on a local copy of the app, with made-up addresses. The Vitest tests and the deploy ran at commit `ac29cf5`, the rest at `a69ccc0`, which has the same app code. Nothing ran on the live app.

## What #353 asked for

| Asked                                                                                      | Shown by                                                                               |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| The current list is copied once, by the deploy                                             | `01-list-copied-by-the-deploy.png`, and "The deploy" below                             |
| An admin invites someone, who can then sign up with no restart                             | `02-typo-named.png` to `04-invited.png`, `06-invited-person-signed-up.png`             |
| Someone not on the list is refused                                                         | `05-stranger-refused.png`, and "Every door" below                                      |
| A removed person is signed out on their next click, and a payment under way still finishes | `07-before-removing.png`, `tests/e2e/pilot.spec.ts`, `tests/server/auth/pilot.test.ts` |
| An admin who signed in over 10 minutes ago enters the password again                       | `08-password-again.png`                                                                |
| Each add and remove shows who did it and when                                              | `09-removed-and-by-whom.png`                                                           |
| Unused invites end after 30 days and can be renewed or deleted                             | `10-ended-invite.png`                                                                  |
| It works on a phone                                                                        | `11-on-a-phone.png`                                                                    |

## The checks

| Check                                                                                                                                                                           | Result                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| All Vitest tests                                                                                                                                                                | 1,681 passed, 15 skipped, 0 failed                                                                                                                                               |
| All Playwright tests, on the production build                                                                                                                                   | 12 passed                                                                                                                                                                        |
| Rules broken on purpose, one at a time                                                                                                                                          | 81 breaks. A test or the linter caught 79. The other two change nothing a person could see                                                                                       |
| Every door: each API route and page, called as a stranger and as a removed payer and shop                                                                                       | 96 of 96 give the removed person what they give a stranger. 69 of them answer an invited person differently, so the check can tell                                               |
| The deploy: the command from `railway.json`, run as Railway runs it (no shell, only the server's files), for both services at once, on a database as the live version leaves it | All 7 people copied once, both succeed, no address printed. A later deploy copies nothing and brings nobody back. A list with a broken entry stops the deploy with nobody copied |
| What PostHog hears while an admin works on the page                                                                                                                             | No address. With the page's `ph-no-capture` mark taken off, one address does go out, so the check can tell                                                                       |
| The page with a real mouse and keyboard, in Chrome and in Safari's engine at phone size                                                                                         | 18 of 18 checks                                                                                                                                                                  |

## Found by attacking it, and fixed

Two independent reviews tried to break the design and then the finished page. The last row was found by reading the logs of past deploys before this one was pushed.

| Found                                                                                                                                                     | Now                                                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A failed copy could print an address, if the database named one in its error                                                                              | The copy logs nothing the database says                                               |
| After a change far down the list, the result was written off screen                                                                                       | The page moves to the result                                                          |
| A change refused because another admin was first left the old row on screen                                                                               | The list loads again                                                                  |
| Renewing someone emptied a half-filled form                                                                                                               | The form keeps what was typed                                                         |
| A long note without spaces made the page wider than the screen                                                                                            | It wraps                                                                              |
| A session that had ended gave only an error                                                                                                               | The page asks for the password                                                        |
| Railway runs the deploy command without a shell, so the copy after an `&&` would never have run, and the app would have gone live with nobody on the list | One package script holds both steps, and a test runs the command the way Railway does |

## Not shown yet

Three points of #353 need the live app: a tester added there signs up, all current testers can still sign in after the deploy, and `PILOT_ALLOWED_EMAILS` is deleted from Railway.
