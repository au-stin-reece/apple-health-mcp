# HealthBridge iPhone app

Reads your Apple Health data and sends it to your server. It syncs every time you open it,
and in the background when Apple Health gets new data (a finished workout, a weigh-in, new steps).

There's no App Store or TestFlight version. You build it from this repo in Xcode, sign it with your own Apple account,
and install it on your own iPhone.

| File | What it does |
| --- | --- |
| `HealthBridgeApp.swift` | App start-up; sets up background syncing |
| `ContentView.swift` | The one screen: server settings, Health permission, sync status |
| `HealthMetrics.swift` | Which Health measurements to read, and their units |
| `HealthReader.swift` | Reads daily totals, sleep and workouts from HealthKit |
| `SyncEngine.swift` | Decides what's new and uploads it |
| `BackgroundSync.swift` | Wakes up in the background when Health data changes |
| `ServerClient.swift` | Talks to the server |
| `AppSettings.swift` | Remembers settings (the key goes in the Keychain) |
| `WorkoutNames.swift` | Turns HealthKit workout types into names the server knows |
| `Assets.xcassets` | The app icon (normal, dark and tinted). Its drawings are in `design/app-icon/` |
| `project.yml` | Recipe that XcodeGen turns into an Xcode project |
| `Signing.xcconfig.example` | Template for your Team ID and bundle ID. Copy it to `Signing.xcconfig` |

## One-time setup on your Mac

**1. Install Xcode** from the Mac App Store. Open it once, and let it install the iOS components it offers.

**2. Install Homebrew**, a tool that installs other tools, by following [brew.sh](https://brew.sh). Then install
XcodeGen, which turns `project.yml` into an Xcode project:

```bash
brew install xcodegen
```

**3. Get the code**:

```bash
git clone https://github.com/au-stin-reece/apple-health-mcp.git
```

```bash
cd apple-health-mcp
```

**4. Put your signing details in `ios/Signing.xcconfig`.** Copy the example (your copy is gitignored, so it stays on your Mac):

```bash
cp ios/Signing.xcconfig.example ios/Signing.xcconfig
```

Then open `ios/Signing.xcconfig` and fill in:
- `PRODUCT_BUNDLE_IDENTIFIER`: a name unique to you, like `com.yourname.healthbridge`.
- `DEVELOPMENT_TEAM`: depends on your Apple account.
  - **Free Apple Account** (no paid membership needed; HealthKit works with it): leave this empty.
    In step 7 you pick your Personal Team in Xcode instead.
  - **Paid Apple Developer Program**: your Team ID, from [developer.apple.com/account](https://developer.apple.com/account) → Membership details.
    It's 10 characters, like `AB12CD34EF`.

**5. Generate and open the project**:

```bash
cd ios && xcodegen && open HealthBridge.xcodeproj
```

Run `xcodegen` again whenever `project.yml` or `Signing.xcconfig` changes or files are added. You don't need to for edits to existing `.swift` files.

**6. Prepare your iPhone.** Make sure Xcode can see your iPhone. Xcode can install to a paired iPhone on the same network.
If it doesn't see the phone, plug it into the Mac with a cable and tap **Trust** on the phone.
Turn on **Settings → Privacy & Security → Developer Mode** (the phone restarts).

**7. Run it.** In Xcode, sign in under **Xcode → Settings → Accounts** if asked. With a free Apple Account, select the
HealthBridge target → **Signing & Capabilities** and choose your Personal Team as the Team. Running `xcodegen` again
clears that choice, so choose it again afterwards. Pick your iPhone from the device menu at the top of the window,
then press **▶** (Run). The app appears on your phone.

With a free Apple Account, Apple lets the app run for 7 days. After that it won't open: open the project in Xcode
and press **▶** again to rebuild and reinstall it.

## Try it with a test server on your Mac

Before putting the server online, you can test with it running on your Mac. In the `apple-health-mcp` folder:

```bash
npm install
```

```bash
FAKE_DATA=0 npm run dev
```

`FAKE_DATA=0` starts with an empty database so you only see your real data. Note the line
`From your iPhone on the same Wi-Fi, use server address: http://192.168.x.x:8787`.

In the app:
1. Enter that address and the upload key `dev-ingest-token-change-me`, then tap **Save and test connection**.
   If iOS asks to find devices on your local network, tap **Allow**.
2. Tap **Allow access to Health data** and turn on all categories.
3. The first sync uploads the past year. You'll see something like "Sent 4,200 daily values, 180 workouts".

To see what your AI agent would see, use the MCP Inspector, a web page for trying MCP tools:

```bash
npx @modelcontextprotocol/inspector
```

Connect it to `http://localhost:8787/api/mcp` with transport "Streamable HTTP" and the header
`Authorization: Bearer dev-mcp-token-change-me`, then try `get_overview` or `get_period_summary`.

The test server forgets everything when you stop it. That's fine, because the app can re-send. Tap
**Re-send all history** after restarting the server.

## How syncing works

- **Daily totals** (steps, calories, weight, sleep...) are re-sent for the last 7 days each time, because Apple Watch data can arrive late.
  The server overwrites old numbers with new ones, so nothing is double-counted.
- **Workouts** use a bookmark, so only new or deleted workouts are sent.
- **Sleep totals** (the daily `sleep*` metrics, from a wearable) are filed under the evening the night started (Friday night to Saturday morning is Friday). If two apps tracked the same night, the one with more sleep wins.
- **Sleep records** (every Sleep Analysis sample: In Bed, asleep stages, awake) use a bookmark like workouts, going back a year on the first sync.
  The server groups them into nights filed under the morning they ended. In Bed records are how sleep gets in without a watch
  (see "Sleep without a watch" in the main README).
- **Background syncing** is decided by iOS. It's usually within an hour of new data, but it may pause in Low Power Mode
  or if you swipe the app away. Health data is locked while your phone is locked, so a sync can wait until you unlock.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `xcodegen`: "invalid config file path ... Signing.xcconfig" | You skipped step 4. Copy `Signing.xcconfig.example` to `Signing.xcconfig` in `ios/`, run `xcodegen` again |
| Xcode: "Signing for HealthBridge requires a development team" | Free Apple Account: choose your Personal Team under Target → Signing & Capabilities (again after each `xcodegen`). Paid: check `DEVELOPMENT_TEAM` in `ios/Signing.xcconfig`, run `xcodegen` again |
| The app stopped opening after about a week | Free Apple Account installs expire after 7 days. Open the project in Xcode and press **▶** to reinstall |
| Xcode: "Failed to register bundle identifier" | Someone else has that ID. Change `PRODUCT_BUNDLE_IDENTIFIER` in `ios/Signing.xcconfig`, run `xcodegen` |
| Xcode: HealthKit capability / provisioning error | Target → Signing & Capabilities: make sure HealthKit is listed with "Background Delivery" ticked |
| "Can't reach the server" with the Mac server | Phone and Mac on the same Wi-Fi? Server running? macOS firewall may ask to allow `node`. Allow it |
| "The server rejected the upload key" | The key must match `INGEST_TOKEN` (or `dev-ingest-token-change-me` locally) |
| "Server error 400" when you tap Save | The key has a space or a long dash (– or —) in it. Tap the eye button to see it, and retype it |
| Xcode: "PLA Update available" | Apple updated its developer agreement. Accept it at [developer.apple.com/account](https://developer.apple.com/account), wait a few minutes, build again |
| A metric is missing | Settings → Health → Data Access & Devices → HealthBridge: turn that category on |
| Calories eaten missing | Log food in an app that writes to Apple Health (MyFitnessPal, Lose It!, Cronometer...) |
