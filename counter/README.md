# Counter

Counts how many people use an app each day, without knowing who. Cinette uses it, and
other apps can share the same one.

An app sends one message the first time it's used on a day, after the person said yes.
The counter adds one to that day's totals and keeps nothing else: no message, no IP
address and no logs. See [Cinette's privacy policy](../docs/privacy.md#counting-how-many-people-use-cinette)
for how to tell people about it.

## The message

A `POST` to `/count`, answered with `204`:

```json
{
	"app": "cinette",
	"device": "mac",
	"version": "1.0.0",
	"week": true,
	"month": false,
	"first": false,
	"stayed": false
}
```

| Field     | What it says                                                         |
| --------- | -------------------------------------------------------------------- |
| `app`     | The app's name, which has to be in `APPS` in `wrangler.toml`         |
| `device`  | A kind of device in lowercase letters and hyphens, such as `fire-tv` |
| `version` | The app's version, as three numbers                                  |
| `week`    | The first time this week, which starts on Monday                     |
| `month`   | The first time this month                                            |
| `first`   | The first time ever                                                  |
| `stayed`  | The first time since 30 days have passed after `first`               |

Days, weeks and months are in UTC. The totals of a day are its users, the sum of `week`
over a week is that week's users, and so on. `stayed` next to the `first` of a month
earlier says how many people keep the app.

## Adding an app

1. Add its name to `APPS` in `wrangler.toml`, with a comma, and deploy.
2. Ask the person first, and let them change their mind. Send nothing before a yes.
3. Send the message:
    - **From Rust**, use the [`tally`](../crates/tally) crate. It works out what's due.
      The app saves a `Tally` and posts the message. Cinette's
      [`usage.rs`](../apps/player/src-tauri/src/usage.rs) does it in about 40 lines.
    - **From anything else**, keep the answer, the first day and the last day on the
      device, and follow the table above. [`tally`'s tests](../crates/tally/src/tests.rs)
      list the cases that are easy to get wrong.
4. Send no user agent, cookies or other headers that say more than the message does.

## Hosting it

It runs on Cloudflare Workers with a D1 database. The free plan takes 100,000 messages a
day.

```bash
# Put the id it gives in wrangler.toml. The totals are stored in the EU.
pnpm dlx wrangler@4 d1 create app-counter --jurisdiction eu
pnpm dlx wrangler@4 d1 execute app-counter --remote --file schema.sql
pnpm --filter ./counter run deploy
```

Keep `[observability]` off. Cloudflare turns its logs on for a new worker, and they can
keep the IP address of everyone who sends a message.

## Reading the totals

```bash
pnpm --filter ./counter run stats
```

It shows each app's users by day, week and month, and its devices and versions. Anyone can
send a message, so take the totals as a good guess and not as proof.
