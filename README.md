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

   It runs at `http://localhost:8787` with an in-memory database of fake data (120 days of someone who runs 3 times a week, lifts 2 or 3 times, and is slowly losing weight). Nothing is saved when you stop it with Ctrl+C. The keys are `dev-ingest-token-change-me` and `dev-mcp-token-change-me` unless you set your own in a `.env` file (copy `.env.example`).

   To try the [dashboard](#progress-dashboard), add `DASHBOARD_PASSCODE=anything` to `.env` (or the command line) and open `http://localhost:8787/dashboard`.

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

## Progress dashboard

A page at `/dashboard` for checking progress on your phone without asking an agent:

- **Pace:** your weight trend as % of body weight per week, and whether that's too fast, on pace, slower than target, or gaining. It compares your latest 7-day average weight with the one two weeks earlier, so one salty dinner doesn't change the verdict. It needs 3 weigh-ins in each of those weeks.
- **Weight and body fat:** daily readings and the 7-day average, for the last 30 days, 90 days, or all time.
- **This week vs last:** 7-day averages of weight, body fat, steps and sleep.
- **Workouts:** runs and strength sessions per week for the last 8 weeks, with minutes.
- **Sleep:** hours each night, with a 7-night average. A night shows time asleep when a watch or sleep app recorded sleep stages, and time in bed otherwise; the chart says which.

It's off until you set a passcode:

1. In Vercel, go to **Project → Settings → Environment Variables** and add `DASHBOARD_PASSCODE`. Use something long you can still type on a phone, like four random words. Then redeploy.
2. Open `https://<your-app>.vercel.app/dashboard` and enter the passcode. You stay signed in on that browser for 30 days.
3. On iPhone, in Safari, tap **Share → Add to Home Screen**. It opens full screen like an app.

Changing `DASHBOARD_PASSCODE` signs out every browser. After 5 wrong passcodes from one network, or 20 in total, sign-in pauses for 15 minutes. The page doesn't run JavaScript and never contains your upload or MCP keys.

The default target is losing 0.25–0.5% of body weight a week, a common pace for losing fat while keeping muscle. Change it with `DASHBOARD_TARGET_RATE_MIN` and `DASHBOARD_TARGET_RATE_MAX`.

## Sleep without a watch

HealthBridge reads every Sleep Analysis record in Apple Health: In Bed, and the asleep stages a watch or sleep app adds. Without a watch, two iPhone Shortcuts can log In Bed for you: **Bed Start** saves the time when you put the phone on its charger in the evening, and **Bed End** logs In Bed from then until you take it off in the morning. The app syncs those records like any other, and the server turns them into nights.

You need the Shortcuts app (built in) and Health. Both shortcuts keep the saved bedtime in a file called `bedtime.txt` in the Shortcuts folder of iCloud Drive.

**Bed Start** (create a new shortcut with these actions):

1. **Get File** `bedtime.txt` from the Shortcuts folder. Turn **Error If Not Found** off.
2. **If** *File* **has any value**:
   - **Get Dates from Input** (the file), then **Get Time Between Dates**: from that date to **Current Date**, in **Hours**.
   - **If** the result **is less than** 14: **Stop This Shortcut**. (You already went to bed tonight. Getting up and plugging back in doesn't move your bedtime.)
3. **Format Date**: **Current Date**, Date Format **Custom**, format `H` (the hour, 0 to 23). Then **Get Numbers from Input** on it. Call it *Hour*.
4. **If** *Hour* **is greater than or equal to** 18, **Save File**. **Otherwise**, **If** *Hour* **is less than** 3, **Save File**. For both: save **Current Date**, formatted with **Format Date** as **ISO 8601** with time; turn **Ask Where to Save** off, set the path to `bedtime.txt`, and turn **Overwrite If File Exists** on. So only charging between 6 PM and 3 AM counts as going to bed. (Earlier than 6 PM would be filed as a nap.)

**Bed End**:

1. **Get File** `bedtime.txt`, with **Error If Not Found** off. **If** it **does not have any value**: **Stop This Shortcut**.
2. **Format Date**: **Current Date**, Custom format `Hmm` (4:30 AM is 430), then **Get Numbers from Input**. **If** it **is less than** 430: **Stop This Shortcut**. (Unplugging in the middle of the night doesn't end it.)
3. **Get Dates from Input** (the file). Call it *Bedtime*. Then **Delete Files** `bedtime.txt` with **Confirm Before Deleting** off, so a night is only logged once.
4. Check the bedtime was in the evening: **Format Date** *Bedtime* with Custom format `H`, **Get Numbers from Input**, and continue only if it's 18 or more, or less than 3 (the same two **If** blocks as Bed Start).
5. **Get Time Between Dates**: *Bedtime* to **Current Date**, in **Minutes**. **If** it **is between** 180 **and** 840 (3 to 14 hours):
   **Log Health Sample**: type **Sleep Analysis**, value **In Bed**, start date *Bedtime*, end date **Current Date**.

Then make the two automations, in **Shortcuts → Automation → New Automation → Charger**:

- **Is Connected** runs **Bed Start**.
- **Is Disconnected** runs **Bed End**.

Set each to run without asking (**Run Immediately**, or on newer iOS **Enabled** on and **Notify** off), so they work while the phone is locked. The first run asks for access to the file and to Health; allow both. To check it worked, open **Health → Sleep** in the morning: there's an In Bed block for the night. If a night is missing, look in the automation's run history: iOS can keep iCloud Drive files closed while the phone is locked, so plugging in and unplugging with the phone unlocked is the reliable fallback.

Nights are filed under the morning you woke up (Monday night to Tuesday morning is Tuesday), in `USER_TIMEZONE`. Sleep starting between 10 AM and 6 PM counts as a nap and is listed apart from nights. Getting up for an hour or more makes two sessions in the same night, and the time up isn't counted as time in bed.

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
| Database | Daily numbers, workouts, sleep records, goals in Postgres (Neon) | `src/db.ts`, `src/store.ts` |
| Sleep | Groups Sleep Analysis records into nights and naps | `src/sleep.ts` |
| Goals | Daily, weekly and monthly targets, and deadline targets like a goal weight | `src/goals.ts` |
| Summaries | Totals, averages, comparisons, trends | `src/summary.ts` |
| Dashboard `GET /dashboard` | Passcode-locked progress page. Needs `DASHBOARD_PASSCODE`. | `src/dashboard*.ts` |

Vercel serves `src/index.ts` as a Hono app with no extra config.

### Tools

| Tool | Use it for |
| --- | --- |
| `get_overview` | Today's date, units, how fresh the data is, list of goals |
| `get_day` | "How did I do yesterday?" Every metric, workouts, daily goals |
| `get_period_summary` | Weekly and monthly reviews, compared with the previous period |
| `get_metric_trend` | "Is my resting heart rate going down?" Daily series and 7-day average |
| `list_workouts` | Runs (with pace), lifting sessions, and more |
| `get_sleep_nights` | "How have I slept this week?" Bedtime, wake, time in bed, time asleep and stages per night, plus naps |
| `get_goal_progress` | On track, behind or met; hit rate, streaks, weight-goal projection |
| `set_goal` / `archive_goal` | "Set a goal to run 3 times a week" |

### Metrics

Steps, walking and running distance, active calories, exercise minutes, calories eaten, protein, carbs, fat,
sleep (total, deep, REM, core, awake; needs a wearable), resting heart rate, HRV, VO2 max, weight, body fat %.
Sleep nights, including time in bed without a wearable, come from `get_sleep_nights` rather than these daily metrics.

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
| `DASHBOARD_PASSCODE` | Optional. Turns on the [dashboard](#progress-dashboard) and is the passcode for it. |
| `DASHBOARD_SECRET` | Optional. A long random value mixed into the sign-in cookie's key, so the cookie can't be used to guess the passcode offline. Changing it signs every browser out. |
| `DASHBOARD_TARGET_RATE_MIN` / `_MAX` | Optional. Target weight loss in % of body weight per week. Defaults: `0.25` and `0.5`. |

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
  "deleted_workout_ids": [],
  "sleep_samples": [
    { "id": "HealthKit-UUID", "stage": "in_bed",
      "start": "2026-11-22T04:10:00Z", "end": "2026-11-22T11:25:00Z", "source": "Shortcuts" }
  ],
  "deleted_sleep_ids": []
}
```

- `date` is the day in the phone's time zone. Re-sending a day overwrites it, so the phone can re-send recent days.
- Values are in storage units: kg, km, kcal, g, minutes (sleep), bpm, ms, %, mL/kg/min.
- `activity_type` is the HealthKit workout type in snake_case (`running`, `traditional_strength_training`, ...).
- `stage` is one of `in_bed`, `asleep_unspecified`, `asleep_core`, `asleep_deep`, `asleep_rem`, `awake`. Sleep records and workouts are keyed by their HealthKit id, so re-sending one replaces it.

## Privacy

This server holds sensitive health data. Both endpoints and the dashboard require a key or passcode, and an endpoint whose key isn't set refuses every request. Keep the keys out of git (`.env` is ignored), and use different keys for the phone and the agent. Run your own copy: don't send your health data to a server someone else controls.

## License

[MIT](LICENSE)
