import AppIntents

// The three actions your Shortcuts automations run. All of them work while the phone
// is locked and never open the app. They don't show a Shortcuts banner: HealthBridge
// sends its own notification when a night is logged.
//
//   Charger › Is Connected     -> Log Bedtime
//   Charger › Is Disconnected  -> Log Off Charger
//   Alarm › Is Stopped         -> Log Wake

struct LogBedtimeIntent: AppIntent {
    static var title: LocalizedStringResource = "Log Bedtime"
    static var description = IntentDescription("The phone went on the charger. Use it in a \"Charger › Is Connected\" automation.")
    static var openAppWhenRun: Bool = false
    static var authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

    @MainActor
    func perform() async throws -> some IntentResult {
        await SleepTracker.shared.handle(.dock)
        return .result()
    }
}

struct LogOffChargerIntent: AppIntent {
    static var title: LocalizedStringResource = "Log Off Charger"
    static var description = IntentDescription("The phone came off the charger. Use it in a \"Charger › Is Disconnected\" automation.")
    static var openAppWhenRun: Bool = false
    static var authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

    @MainActor
    func perform() async throws -> some IntentResult {
        await SleepTracker.shared.handle(.undock)
        return .result()
    }
}

struct LogWakeIntent: AppIntent {
    static var title: LocalizedStringResource = "Log Wake"
    static var description = IntentDescription("The alarm was stopped, which ends the night. Use it in an \"Alarm › Is Stopped\" automation.")
    static var openAppWhenRun: Bool = false
    static var authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

    @MainActor
    func perform() async throws -> some IntentResult {
        await SleepTracker.shared.handle(.alarm)
        return .result()
    }
}

struct HealthBridgeShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: LogBedtimeIntent(), phrases: ["Log bedtime in \(.applicationName)"], shortTitle: "Log Bedtime", systemImageName: "bed.double.fill")
        AppShortcut(intent: LogOffChargerIntent(), phrases: ["Log off charger in \(.applicationName)"], shortTitle: "Log Off Charger", systemImageName: "bolt.slash.fill")
        AppShortcut(intent: LogWakeIntent(), phrases: ["Log wake up in \(.applicationName)"], shortTitle: "Log Wake", systemImageName: "alarm.fill")
    }
}
