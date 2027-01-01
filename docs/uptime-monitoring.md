# Get an alert when HeyPay stops

HeyPay cannot report its own outage, so an outside service has to check it. This guide sets that up with UptimeRobot. Any checker that reads HTTP status codes works the same way.

## What to check

| Address                                      | 200 means                                                     | 503 or no answer means   |
| -------------------------------------------- | ------------------------------------------------------------- | ------------------------ |
| `https://app.heypayfi.xyz/api/health`        | The app, the database, and Redis work                         | People cannot use HeyPay |
| `https://app.heypayfi.xyz/api/health/worker` | The payment worker finished a heartbeat in the last 3 minutes | Payments are not moving  |

Both addresses are public. They show only whether a part works and how old the last heartbeat is. The checker needs no password, API key, or HeyPay account, so do not give it one.

## Before you start

Wait until the version with `/api/health/worker` is live on both the `heypay` and the `Worker` service in Railway. The worker address answers 503 until about a minute after the new worker starts.

## Turn on the Railway health check

Railway then puts a new version of the app live only after `/api/health` answers 200. It also restarts an app that stops answering.

1. In Railway, open the `heypay` service and select **Settings**.
2. Set **Healthcheck Path** to `/api/health`.
3. Deploy the change.

Do not set this on the `Worker` service. The worker has no web server, so its deploys would fail.

## Create the checks

1. Create an UptimeRobot account and turn on two-factor sign-in.
2. Add an HTTP monitor for each address in the table.
3. Set the interval to 5 minutes and the timeout to 30 seconds.
4. Select who gets the alert email.
5. Send a test alert and confirm that it arrives.

## When an alert arrives

**The app is down.** Open the `heypay` service in Railway and read its logs. If the logs show a database or Redis error, check that service first.

**Only the worker is down.** Open the `Worker` service in Railway, read its logs, and restart it. Payments are saved in the database. The worker picks up unfinished ones after it starts.

**A payment looks stuck.** Look it up before you do anything:

1. Find the transfer in the PayMongo dashboard to see whether the shop was paid.
2. Find the escrow in Stellar Expert to see whether it still holds the crypto.
3. If the transfer is still pending, do not refund it and do not send it again. The shop may still be paid. Contact PayMongo support with the transfer ID.

## What the checks do not cover

- A transfer that stays pending at PayMongo raises no alert. Issue #351 records why HeyPay accepts that risk.
- With a 5-minute interval, an alert can arrive about 8 minutes after the worker stops.
- A worker that restarts often, but runs for more than a minute each time, still looks alive. Look for repeated restarts in Railway.
