import Foundation
import HealthKit

// Reads data out of Apple Health and turns it into the server's format.
//
// Daily numbers (steps, calories, weight...) are computed by HealthKit's own
// statistics queries. They correctly avoid double-counting when both your
// iPhone and Apple Watch record steps at the same time.

final class HealthReader {
    static let shared = HealthReader()
    let store = HKHealthStore()

    static var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }

    // Shows Apple's permission sheet. Note: for privacy, iOS never tells apps
    // whether you allowed or denied reading. Denied data just looks empty.
    func requestAccess() async throws {
        // Read-only: the app never writes to Apple Health.
        try await store.requestAuthorization(toShare: [], read: HealthMetrics.readTypes)
        SyncState.askedForHealthAccess = true
    }

    // ---- Dates ----

    let calendar = Calendar.current

    private let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .current
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    func dayString(_ date: Date) -> String { dayFormatter.string(from: date) }
    func date(fromDay day: String) -> Date? { dayFormatter.date(from: day) }

    // ---- Daily values ----

    // All daily values for days from `firstDay` through `lastDay` (both start-of-day dates).
    func dailyValues(firstDay: Date, lastDay: Date) async throws -> [DailyValue] {
        let start = calendar.startOfDay(for: firstDay)
        let end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: lastDay))!
        var values: [DailyValue] = []
        for metric in HealthMetrics.quantities {
            values += try await daily(metric, start: start, end: end)
        }
        values += try await sleep(start: start, end: end)
        return values
    }

    private func daily(_ metric: QuantityMetric, start: Date, end: Date) async throws -> [DailyValue] {
        let options: HKStatisticsOptions
        switch metric.combine {
        case .sum: options = .cumulativeSum
        case .average: options = .discreteAverage
        case .latest: options = .mostRecent
        }
        let descriptor = HKStatisticsCollectionQueryDescriptor(
            predicate: .quantitySample(type: metric.type, predicate: HKQuery.predicateForSamples(withStart: start, end: end)),
            options: options,
            anchorDate: start,
            intervalComponents: DateComponents(day: 1)
        )
        let collection: HKStatisticsCollection
        do {
            collection = try await descriptor.result(for: store)
        } catch let error as HKError where error.code == .errorNoData {
            return []
        }

        var values: [DailyValue] = []
        collection.enumerateStatistics(from: start, to: end) { stats, _ in
            let quantity: HKQuantity?
            switch metric.combine {
            case .sum: quantity = stats.sumQuantity()
            case .average: quantity = stats.averageQuantity()
            case .latest: quantity = stats.mostRecentQuantity()
            }
            guard let quantity else { return }
            let value = quantity.doubleValue(for: metric.unit) * metric.scale
            values.append(DailyValue(date: self.dayString(stats.startDate), metric: metric.key, value: value))
        }
        return values
    }

    // ---- Sleep ----
    //
    // A night is filed under the evening it started: anything that starts between
    // noon on the day and noon the next day (Friday night -> Friday). If several apps or devices
    // recorded the same night (e.g. Apple Watch and a sleep app), we use the one
    // that recorded the most sleep instead of adding them together.

    func sleep(start: Date, end: Date) async throws -> [DailyValue] {
        let twelveHours: TimeInterval = 12 * 3600
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HealthMetrics.sleep, predicate: HKQuery.predicateForSamples(withStart: start, end: end.addingTimeInterval(twelveHours)))],
            sortDescriptors: [SortDescriptor(\.startDate)]
        )
        let samples = try await descriptor.result(for: store)

        struct Night { var core = 0.0, deep = 0.0, rem = 0.0, unspecified = 0.0, awake = 0.0
            var asleep: Double { core + deep + rem + unspecified }
            var hasStages: Bool { core + deep + rem > 0 }
        }
        var nights: [String: [String: Night]] = [:] // day -> source -> totals
        let firstDay = dayString(start)
        let lastDay = dayString(end.addingTimeInterval(-1))

        for sample in samples {
            let day = dayString(sample.startDate.addingTimeInterval(-twelveHours))
            guard day >= firstDay, day <= lastDay else { continue }
            let minutes = sample.endDate.timeIntervalSince(sample.startDate) / 60
            let source = sample.sourceRevision.source.bundleIdentifier
            var night = nights[day]?[source] ?? Night()
            switch HKCategoryValueSleepAnalysis(rawValue: sample.value) ?? .inBed {
            case .asleepCore: night.core += minutes
            case .asleepDeep: night.deep += minutes
            case .asleepREM: night.rem += minutes
            case .asleepUnspecified: night.unspecified += minutes
            case .awake: night.awake += minutes
            default: continue // "in bed" isn't sleep
            }
            nights[day, default: [:]][source] = night
        }

        var values: [DailyValue] = []
        for (day, bySource) in nights {
            guard let best = bySource.values.max(by: { $0.asleep < $1.asleep }), best.asleep > 0 else { continue }
            values.append(DailyValue(date: day, metric: "sleep", value: best.asleep))
            values.append(DailyValue(date: day, metric: "sleep_awake", value: best.awake))
            if best.hasStages {
                values.append(DailyValue(date: day, metric: "sleep_deep", value: best.deep))
                values.append(DailyValue(date: day, metric: "sleep_rem", value: best.rem))
                values.append(DailyValue(date: day, metric: "sleep_core", value: best.core))
            }
        }
        return values
    }

    // ---- Sleep samples ----
    //
    // Every Sleep Analysis sample as Apple Health has it (In Bed, asleep stages,
    // awake), so the server can work out nights itself. In Bed is how sleep gets in
    // without a watch: Shortcuts can log it when the phone goes on and off its charger.
    // Same bookmark idea as workouts below; the first sync goes back a year.

    struct SleepChanges {
        let added: [SleepSampleUpload]
        let deletedIDs: [String]
        let anchor: HKQueryAnchor
        let reachedLimit: Bool
    }

    func sleepChanges(since anchor: HKQueryAnchor?, backfillDays: Int, limit: Int = 2000) async throws -> SleepChanges {
        let from = calendar.date(byAdding: .day, value: -backfillDays, to: Date())!
        let predicate = HKQuery.predicateForSamples(withStart: from, end: nil)
        let descriptor = HKAnchoredObjectQueryDescriptor(predicates: [.categorySample(type: HealthMetrics.sleep, predicate: predicate)], anchor: anchor, limit: limit)
        let result = try await descriptor.result(for: store)
        return SleepChanges(
            added: result.addedSamples.compactMap { sample in
                guard let stage = Self.sleepStage(sample.value) else { return nil }
                return SleepSampleUpload(
                    id: sample.uuid.uuidString,
                    stage: stage,
                    start: isoFormatter.string(from: sample.startDate),
                    end: isoFormatter.string(from: sample.endDate),
                    source: sample.sourceRevision.source.name
                )
            },
            deletedIDs: result.deletedObjects.map(\.uuid.uuidString),
            anchor: result.newAnchor,
            reachedLimit: result.addedSamples.count + result.deletedObjects.count >= limit
        )
    }

    // The server's name for each Sleep Analysis value. Unknown future values are skipped.
    static func sleepStage(_ value: Int) -> String? {
        switch HKCategoryValueSleepAnalysis(rawValue: value) {
        case .inBed: return "in_bed"
        case .asleepUnspecified: return "asleep_unspecified"
        case .asleepCore: return "asleep_core"
        case .asleepDeep: return "asleep_deep"
        case .asleepREM: return "asleep_rem"
        case .awake: return "awake"
        default: return nil
        }
    }

    // ---- Workouts ----
    //
    // An "anchored" query is like a bookmark: give HealthKit the bookmark from
    // last time, and it returns only workouts added or deleted since then.

    struct WorkoutChanges {
        let added: [WorkoutUpload]
        let deletedIDs: [String]
        let anchor: HKQueryAnchor
        let reachedLimit: Bool
    }

    func workoutChanges(since anchor: HKQueryAnchor?, limit: Int = 300) async throws -> WorkoutChanges {
        let descriptor = HKAnchoredObjectQueryDescriptor(predicates: [.workout()], anchor: anchor, limit: limit)
        let result = try await descriptor.result(for: store)
        return WorkoutChanges(
            added: result.addedSamples.map(upload),
            deletedIDs: result.deletedObjects.map(\.uuid.uuidString),
            anchor: result.newAnchor,
            reachedLimit: result.addedSamples.count + result.deletedObjects.count >= limit
        )
    }

    private let isoFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private func upload(_ workout: HKWorkout) -> WorkoutUpload {
        let distance = HealthMetrics.workoutDistanceTypes
            .compactMap { workout.statistics(for: HKQuantityType($0))?.sumQuantity() }
            .first?
            .doubleValue(for: .meter())
        let energy = workout.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie())
        let heart = workout.statistics(for: HealthMetrics.heartRate)

        return WorkoutUpload(
            id: workout.uuid.uuidString,
            activityType: workout.workoutActivityType.serverName,
            start: isoFormatter.string(from: workout.startDate),
            end: isoFormatter.string(from: workout.endDate),
            durationS: workout.duration,
            distanceM: distance,
            energyKcal: energy,
            avgHeartRate: heart?.averageQuantity()?.doubleValue(for: HealthMetrics.bpm),
            maxHeartRate: heart?.maximumQuantity()?.doubleValue(for: HealthMetrics.bpm),
            source: workout.sourceRevision.source.name
        )
    }

    static func archive(_ anchor: HKQueryAnchor) -> Data? {
        try? NSKeyedArchiver.archivedData(withRootObject: anchor, requiringSecureCoding: true)
    }

    static func unarchive(_ data: Data?) -> HKQueryAnchor? {
        guard let data else { return nil }
        return try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: data)
    }
}
