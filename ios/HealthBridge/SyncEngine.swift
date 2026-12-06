import Foundation
import HealthKit

// Decides what to send to the server, and sends it.
//
// Each sync:
//   1. Daily values: re-sends the last 7 days (Apple Watch data can arrive late,
//      and the server simply overwrites a day with the newer numbers).
//      The very first sync backfills a year of history, in 60-day batches.
//   2. Workouts: sends only workouts added or deleted since the last sync.
//   3. Sleep samples (In Bed, stages): the same, added or deleted since the last sync.
//
// It's an `actor`, which means only one sync can run at a time. If a second
// sync is asked for while one is running, it just waits for the running one.

struct SyncSummary {
    var daily = 0
    var workouts = 0
    var deleted = 0
    var sleep = 0

    var text: String {
        "Sent \(daily) daily values, \(workouts) workouts, \(sleep) sleep records" + (deleted > 0 ? ", \(deleted) deletions" : "")
    }
}

actor SyncEngine {
    static let shared = SyncEngine()

    static let backfillDays = 365
    static let resendDays = 7
    static let batchDays = 60

    private let health = HealthReader.shared
    private var running: Task<SyncSummary, Error>?

    // `background` syncs are skipped if one succeeded in the last minute, because
    // HealthKit often sends several "new data" wake-ups at once.
    @discardableResult
    func sync(background: Bool = false) async throws -> SyncSummary {
        if let running { return try await running.value }
        if background, let last = SyncState.lastSuccess, Date().timeIntervalSince(last) < 60 { return SyncSummary() }

        let task = Task { try await self.performSync() }
        running = task
        defer { running = nil }
        do {
            let summary = try await task.value
            SyncState.lastSuccess = Date()
            if background { SyncState.lastBackgroundSuccess = Date() }
            SyncState.lastMessage = summary.text
            SyncState.lastError = nil
            return summary
        } catch {
            SyncState.lastError = Self.describe(error)
            throw error
        }
    }

    private func performSync() async throws -> SyncSummary {
        let client = try ServerClient(settings: AppSettings())
        var summary = SyncSummary()

        let calendar = health.calendar
        let today = calendar.startOfDay(for: Date())

        // 1. Daily values, oldest batch first, remembering progress after each
        //    batch so a sync cut short in the background can pick up where it stopped.
        let resendFrom = calendar.date(byAdding: .day, value: -(Self.resendDays - 1), to: today)!
        var from = calendar.date(byAdding: .day, value: -(Self.backfillDays - 1), to: today)!
        if let through = SyncState.dailyUploadedThrough.flatMap(health.date(fromDay:)) {
            from = min(calendar.date(byAdding: .day, value: 1, to: through)!, resendFrom)
        }
        while from <= today {
            let to = min(calendar.date(byAdding: .day, value: Self.batchDays - 1, to: from)!, today)
            let values = try await health.dailyValues(firstDay: from, lastDay: to)
            if !values.isEmpty {
                let result = try await client.upload(IngestPayload(daily: values))
                summary.daily += result.dailySaved
            }
            // Don't mark today as "done": it keeps changing until midnight.
            let doneThrough = min(to, calendar.date(byAdding: .day, value: -1, to: today)!)
            if doneThrough >= from { SyncState.dailyUploadedThrough = health.dayString(doneThrough) }
            from = calendar.date(byAdding: .day, value: 1, to: to)!
        }

        // 2. Workouts since the last bookmark, in batches.
        var anchor = HealthReader.unarchive(SyncState.workoutAnchor)
        while true {
            let changes = try await health.workoutChanges(since: anchor)
            if !changes.added.isEmpty || !changes.deletedIDs.isEmpty {
                let result = try await client.upload(IngestPayload(workouts: changes.added, deletedWorkoutIds: changes.deletedIDs))
                summary.workouts += result.workoutsSaved
                summary.deleted += result.workoutsDeleted
            }
            // Only move the bookmark after the server confirmed it saved the batch.
            anchor = changes.anchor
            SyncState.workoutAnchor = HealthReader.archive(changes.anchor)
            if !changes.reachedLimit { break }
        }

        // 3. Sleep samples since the last bookmark, in batches.
        var sleepAnchor = HealthReader.unarchive(SyncState.sleepAnchor)
        while true {
            let changes = try await health.sleepChanges(since: sleepAnchor, backfillDays: Self.backfillDays)
            if !changes.added.isEmpty || !changes.deletedIDs.isEmpty {
                let result = try await client.upload(IngestPayload(sleepSamples: changes.added, deletedSleepIds: changes.deletedIDs))
                summary.sleep += result.sleepSaved ?? 0
                summary.deleted += changes.deletedIDs.count
            }
            sleepAnchor = changes.anchor
            SyncState.sleepAnchor = HealthReader.archive(changes.anchor)
            if !changes.reachedLimit { break }
        }
        return summary
    }

    static func describe(_ error: Error) -> String {
        if let hk = error as? HKError, hk.code == .errorDatabaseInaccessible {
            return "Health data is locked while the phone is locked. It will sync after you unlock."
        }
        if let urlError = error as? URLError {
            switch urlError.code {
            case .notConnectedToInternet: return "No internet connection."
            case .cannotFindHost, .cannotConnectToHost, .timedOut: return "Can't reach the server. Check the address (and that your Mac's server is running, if testing locally)."
            case .appTransportSecurityRequiresSecureConnection: return "iOS requires https:// for this address. (http:// only works for a computer on your Wi-Fi.)"
            default: break
            }
        }
        return error.localizedDescription
    }
}
