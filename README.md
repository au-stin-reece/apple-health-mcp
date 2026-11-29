# apple-health-mcp

Sync Apple Health from your iPhone to a server you own, and let your AI agent read it over MCP.
Ask about your health data, track goals, and get daily and weekly summaries.

You need three things: a Vercel account, Grok Bot, and a Mac with Xcode. The iPhone app isn't on the App Store or TestFlight: you clone this repo and build the app in Xcode with your own Apple account.

## Deploy the server

1. Make two different random keys. Keep them somewhere safe; you need them again later.

   ```bash
   openssl rand -hex 32
   ```

   Run it twice. The first is your `INGEST_TOKEN` (for the iPhone app). The second is your `MCP_TOKEN` (for your agent).

2. Click the button.

   [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fau-stin-reece%2Fapple-health-mcp&project-name=apple-health-mcp&repository-name=apple-health-mcp&env=INGEST_TOKEN%2CMCP_TOKEN%2CUSER_TIMEZONE%2CUNITS&envDefaults=%7B%22USER_TIMEZONE%22%3A%22America%2FNew_York%22%2C%22UNITS%22%3A%22imperial%22%7D&envDescription=Two%20different%20random%20keys%20of%2016%2B%20characters%20%28openssl%20rand%20-hex%2032%29%2C%20your%20time%20zone%2C%20and%20imperial%20or%20metric.&envLink=https%3A%2F%2Fgithub.com%2Fau-stin-reece%2Fapple-health-mcp%23settings&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D)

3. Follow Vercel's steps:
   - Pick where to create your copy of the repo. Vercel creates a new private GitHub repository named `apple-health-mcp`. If you already have a repository with that name, change the name on the form to one you don't use. The copy is a single initial commit. It doesn't copy this repo's git history, and it may leave out the CI workflow (`.github/workflows/ci.yml`).
   - Add the Neon Postgres database it offers. The Free plan needs no credit card. This sets `DATABASE_URL`. The server creates its tables on the first request. Neon's setup turns on **Auth** by default. This server doesn't use Auth, and it worked with Auth left on.
   - Fill in the four settings: paste your two keys, set `USER_TIMEZONE` to your time zone (for example `Europe/London`), and set `UNITS` to `imperial` or `metric`. The form starts with `America/New_York` and `imperial`. See [Settings](#settings).
   - Click **Deploy**. Vercel may ask for the 6-digit code from your authenticator app before it starts the deployment.

4. When the build finishes, Vercel shows your project with an address like `https://<your-app>.vercel.app`. Open it in a browser. You see:

   ```json
   {"name":"health-bridge","status":"ok"}
   ```

   If that address shows a Vercel login page instead of this JSON, the iPhone app and your agent can't use it.

5. Check your upload key works:

   ```bash
   curl -H "Authorization: Bearer <INGEST_TOKEN>" https://<your-app>.vercel.app/api/ingest
   ```

   You see `{"ok":true,"timezone":"...","units":"..."}` with your settings. If you see `INGEST_TOKEN is not configured`, the key is missing or shorter than 16 characters. Fix it in **Project → Settings → Environment Variables**, then redeploy.

Next, [set up the iPhone app](#set-up-the-iphone-app), then [connect your agent](#connect-your-agent).

## Try it on your computer

This step is optional. You need [Node.js](https://nodejs.org) 20.12 or later.

1. Install dependencies:

   ```bash
   npm install
   ```

2. Start the server:

   ```bash
   npm run dev
   ```

   It runs at `http://localhost:8787` with an in-memory database of fake data (90 days of someone who runs and lifts 3 times a week). Nothing is saved when you stop it with Ctrl+C. The keys are `dev-ingest-token-change-me` and `dev-mcp-token-change-me` unless you set your own in a `.env` file (copy `.env.example`).

   To start with an empty database, for example to test the iPhone app with your real data, run `FAKE_DATA=0 npm run dev`.

3. Run the tests:

   ```bash
   npm test
   ```

## Set up the iPhone app

The HealthBridge app reads Apple Health and uploads it to your server. There's no App Store or TestFlight version. You build it yourself: clone this repo, open the app in Xcode, sign it with your own Apple account (a free one works), and install it on your iPhone from Xcode. Step by step: [`ios/README.md`](ios/README.md).

In the app:

1. Enter `https://<your-app>.vercel.app` as the server address and your `INGEST_TOKEN` as the upload key.
2. Tap **Save and test connection**.
3. Tap **Allow access to Health data** and turn on all categories. The first sync sends the past year.

## Connect your agent

The MCP address is `https://<your-app>.vercel.app/api/mcp`, with the header `Authorization: Bearer <MCP_TOKEN>`.

In [Grok Bot](https://docs.x.ai/grok-bot), ask in chat to add a remote MCP connector with that address. It collects the key in a secure field. Then ask "How did I do yesterday?"

Some clients save the tool list when you add the connector and never fetch it again. If your agent doesn't see a new tool after an update, remove the connector and add it at a new address, such as `.../api/mcp?v=2`. The server ignores the query string. `get_overview` always lists the tools the server has now.

## How it works

```
 iPhone                    server (Vercel)                    AI agent
┌──────────────┐  sends   ┌──────────────────────────┐ asks  ┌─────────────┐
│ HealthBridge │ ───────▶ │ Database  +  MCP server  │ ◀──── │ Grok Bot    │
│ (reads       │  health  │ (stores     (answers     │ tools │             │
│  HealthKit)  │  data    │  history)    questions)  │       │             │
└──────────────┘          └──────────────────────────┘       └─────────────┘
   ios/                          src/
```

Apple Health data lives only on your iPhone, so an app on the phone sends it out. The server stores the history and answers your agent's questions.

| Piece | What it does | File |
| --- | --- | --- |
| Ingest endpoint `POST /api/ingest` | The iPhone app uploads data here. Needs `INGEST_TOKEN`. | `src/ingest.ts` |
| MCP endpoint `POST /api/mcp` | Your agent calls tools here. Needs `MCP_TOKEN`. | `src/mcp.ts` |
| Database | Daily numbers, workouts, goals in Postgres (Neon) | `src/db.ts`, `src/store.ts` |
| Goals | Daily, weekly and monthly targets, and deadline targets like a goal weight | `src/goals.ts` |
| Summaries | Totals, averages, comparisons, trends | `src/summary.ts` |

Vercel serves `src/index.ts` as a Hono app with no extra config.

### Tools

| Tool | Use it for |
| --- | --- |
| `get_overview` | Today's date, units, how fresh the data is, list of goals |
| `get_day` | "How did I do yesterday?" Every metric, workouts, daily goals |
| `get_period_summary` | Weekly and monthly reviews, compared with the previous period |
| `get_metric_trend` | "Is my resting heart rate going down?" Daily series and 7-day average |
| `list_workouts` | Runs (with pace), lifting sessions, and more |
| `get_goal_progress` | On track, behind or met; hit rate, streaks, weight-goal projection |
| `set_goal` / `archive_goal` | "Set a goal to run 3 times a week" |

### Metrics

Steps, walking and running distance, active calories, exercise minutes, calories eaten, protein, carbs, fat,
sleep (total, deep, REM, core, awake; needs a wearable), resting heart rate, HRV, VO2 max, weight, body fat %.

- Calories eaten appear in Apple Health only if you log food in an app that writes to Health (MyFitnessPal, Lose It!, Cronometer).
- For weightlifting, Apple Health records the workout's time, calories and heart rate, but not sets, reps or weights.

## Settings

The deploy button asks for these. To change one later, go to **Project → Settings → Environment Variables** in Vercel, then redeploy. For local runs, put them in `.env` (see `.env.example`).

| Name | Meaning |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. The Neon integration sets it. Leave it empty locally to use the in-memory database. |
| `INGEST_TOKEN` | Key the iPhone app sends. 16 or more characters. |
| `MCP_TOKEN` | A different key your agent sends. 16 or more characters. |
| `USER_TIMEZONE` | Time zone name such as `America/New_York`. Decides what "today" and "this week" mean. |
| `UNITS` | `imperial` (lb, mi) or `metric` (kg, km) |

## Upload format

The iPhone app sends this to `POST /api/ingest`:

```json
{
  "daily": [
    { "date": "2026-11-22", "metric": "steps", "value": 8123 },
    { "date": "2026-11-22", "metric": "weight", "value": 84.2 }
  ],
  "workouts": [
    { "id": "HealthKit-UUID", "activity_type": "running",
      "start": "2026-11-22T13:05:00Z", "end": "2026-11-22T13:41:00Z",
      "duration_s": 2160, "distance_m": 5000, "energy_kcal": 380,
      "avg_heart_rate": 151, "max_heart_rate": 171, "source": "Apple Watch" }
  ],
  "deleted_workout_ids": []
}
```

- `date` is the day in the phone's time zone. Re-sending a day overwrites it, so the phone can re-send recent days.
- Values are in storage units: kg, km, kcal, g, minutes (sleep), bpm, ms, %, mL/kg/min.
- `activity_type` is the HealthKit workout type in snake_case (`running`, `traditional_strength_training`, ...).

## Privacy

This server holds sensitive health data. Both endpoints require a key, and an endpoint whose key isn't set refuses every request. Keep the keys out of git (`.env` is ignored), and use different keys for the phone and the agent. Run your own copy: don't send your health data to a server someone else controls.

## License

[MIT](LICENSE)
