# The email a shop gets when a customer pays it

Issue: #350. Ran on December 28, 2026 on this Mac, with throwaway Postgres and Redis. No real email was sent and nothing ran on the live app.

The pictures show the message the real worker process handed to a stand-in for Brevo, for a made-up payment on the mock rail. The stand-in refused the first try with a 503, and the worker sent the message once on the second. The grey line and the heading above the message are added to the picture, to show the subject and the address.

- `01-email-desktop.png`: 1024 px wide
- `02-email-phone.png`: 390 px wide

Not checked yet: one real payment on the live app, with a real inbox.
