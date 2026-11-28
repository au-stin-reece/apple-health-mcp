import BackgroundTasks
import HealthKit

// Keeps data flowing to the server without opening the app.
//
// Two mechanisms, belt and braces:
//   1. HealthKit "background delivery": iOS wakes the app when new data of a
//      watched type is saved, e.g. right after a workout ends or you weigh in.
//      Steps and calories are delivered at most about once an hour.
//   2. Background app refresh: iOS runs the app every few hours as a backup.
//
// iOS decides the exact timing (it saves battery), so syncs won't be instant,
// and it may skip background syncs while Low Power Mode is on or after you
// swipe the app away in the app switcher. Opening the app always syncs.

enum BackgroundSync {
    static let refreshTaskID = "healthbridge.refresh" // must match Info.plist

    // Types that wake the app. Each sync also re-sends everything else for the last
    // 7 days, so we don't need to watch every single type.
    private static let watched: [(HKSampleType, HKUpdateFrequency)] = [
        (HKObjectType.workoutType(), .immediate),
        (HKQuantityType(.bodyMass), .immediate),
        (HKCategoryType(.sleepAnalysis), .hourly),
        (HKQuantityType(.stepCount), .hourly),
        (HKQuantityType(.dietaryEnergyConsumed), .hourly),
    ]

    private static var observing = false

    // Must be called every time the app launches, including background launches,
    // so iOS knows who to hand the wake-up to.
    static func startObserving() {
        guard !observing else { return }
        observing = true
        let store = HealthReader.shared.store
        for (type, frequency) in watched {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, completionHandler, error in
                guard error == nil else { return completionHandler() }
                Task {
                    _ = try? await SyncEngine.shared.sync(background: true)
                    completionHandler() // tell iOS we're done, or it stops waking us
                }
            }
            store.execute(query)
            store.enableBackgroundDelivery(for: type, frequency: frequency) { success, error in
                if let error { print("Background delivery for \(type) failed: \(error)") }
            }
        }
    }

    static func registerRefreshTask() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: refreshTaskID, using: nil) { task in
            handleRefresh(task as! BGAppRefreshTask)
        }
    }

    static func scheduleRefresh(at date: Date = Date(timeIntervalSinceNow: 3 * 3600)) {
        let request = BGAppRefreshTaskRequest(identifier: refreshTaskID)
        request.earliestBeginDate = date
        try? BGTaskScheduler.shared.submit(request)
    }

    private static func handleRefresh(_ task: BGAppRefreshTask) {
        scheduleRefresh() // book the next one
        let work = Task {
            let ok = (try? await SyncEngine.shared.sync(background: true)) != nil
            task.setTaskCompleted(success: ok)
        }
        task.expirationHandler = { work.cancel() }
    }
}
