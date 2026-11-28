import CoreLocation
import CoreMotion
import Foundation
import HealthKit
import UserNotifications

// The outside world sleep tracking talks to: Apple Health, location, motion, notifications.

// MARK: - Apple Health

/// Writes each night as In Bed blocks, with Awake blocks for gaps, tagged so a night
/// can be found and replaced later (when Grok Bot corrects it).
///
/// Apple's docs: while the phone is locked, apps can't read Health but can still save
/// to it. HealthKit keeps the new samples aside and merges them in at the next unlock.
final class SleepHealth {
    static let shared = SleepHealth()
    static let nightKey = "HealthBridgeNight" // metadata: the night's date, e.g. "2026-11-24"

    private let store = HealthReader.shared.store
    private let type = HKCategoryType(.sleepAnalysis)

    var canWrite: Bool { HKHealthStore.isHealthDataAvailable() && store.authorizationStatus(for: type) == .sharingAuthorized }

    var statusText: String {
        guard HKHealthStore.isHealthDataAvailable() else { return "Not available" }
        switch store.authorizationStatus(for: type) {
        case .sharingAuthorized: return "Allowed"
        case .sharingDenied: return "Turned off"
        default: return "Not set up"
        }
    }

    /// Like statusText, but tells "never asked to save" apart from "turned off".
    /// iOS reports .sharingDenied in both cases once the app has asked to *read* sleep
    /// (the first version of the app only read it), so ask whether iOS would still show
    /// its permission sheet: if it would, saving was never requested.
    func status() async -> String {
        let text = statusText
        guard text == "Turned off" else { return text }
        let request = try? await store.statusForAuthorizationRequest(toShare: [type], read: HealthMetrics.readTypes)
        return request == .shouldRequest ? "Not set up" : text
    }

    func requestAccess() async throws {
        try await store.requestAuthorization(toShare: [type], read: HealthMetrics.readTypes)
    }

    func write(nightDate: String, timeZoneID: String, segments: [Segment]) async throws {
        guard canWrite else { throw SleepHealthError.notAllowed }
        let metadata: [String: Any] = [HKMetadataKeyTimeZone: timeZoneID, Self.nightKey: nightDate]
        var samples: [HKCategorySample] = segments.map {
            HKCategorySample(type: type, value: HKCategoryValueSleepAnalysis.inBed.rawValue, start: $0.start, end: $0.end, metadata: metadata)
        }
        for (a, b) in zip(segments, segments.dropFirst()) where b.start > a.end {
            samples.append(HKCategorySample(type: type, value: HKCategoryValueSleepAnalysis.awake.rawValue, start: a.end, end: b.start, metadata: metadata))
        }
        guard !samples.isEmpty else { return }
        try await store.save(samples)
    }

    /// Removes this app's samples for one night. Fails while the phone is locked; callers retry later.
    func delete(nightDate: String) async throws {
        let predicate = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForObjects(withMetadataKey: Self.nightKey, allowedValues: [nightDate]),
            HKQuery.predicateForObjects(from: HKSource.default()),
        ])
        _ = try await store.deleteObjects(of: type, predicate: predicate)
    }
}

enum SleepHealthError: LocalizedError {
    case notAllowed
    var errorDescription: String? { "HealthBridge isn't allowed to write sleep to Apple Health yet." }
}

// MARK: - Location

/// City-level location at bedtime. Asks for "Always" (so it works while the phone is
/// locked), and Info.plist asks iOS to default to approximate location.
@MainActor
final class SleepLocation: NSObject, CLLocationManagerDelegate {
    static let shared = SleepLocation()
    private let manager = CLLocationManager()
    private var waiting: [CheckedContinuation<CLLocation?, Never>] = []
    private var upgradeToAlways = false
    var onChange: (() -> Void)?

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
    }

    var statusText: String {
        switch manager.authorizationStatus {
        case .authorizedAlways: return manager.accuracyAuthorization == .reducedAccuracy ? "Always, approximate" : "Always"
        case .authorizedWhenInUse: return "Only while using"
        case .denied: return "Turned off"
        case .restricted: return "Restricted"
        default: return "Not set up"
        }
    }

    var isAlways: Bool { manager.authorizationStatus == .authorizedAlways }

    /// iOS only offers "Always" after "While Using", so this asks twice.
    func requestAccess() {
        switch manager.authorizationStatus {
        case .notDetermined:
            upgradeToAlways = true
            manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse:
            manager.requestAlwaysAuthorization()
        default:
            break
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            if self.upgradeToAlways, manager.authorizationStatus == .authorizedWhenInUse {
                self.upgradeToAlways = false
                manager.requestAlwaysAuthorization()
            }
            self.onChange?()
        }
    }

    func currentPlace(timeout: TimeInterval = 15) async -> Place? {
        guard isAlways || manager.authorizationStatus == .authorizedWhenInUse else { return nil }
        let location: CLLocation? = await withCheckedContinuation { continuation in
            waiting.append(continuation)
            if waiting.count == 1 { manager.requestLocation() }
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(timeout))
                self.resolve(nil)
            }
        }
        guard let location else { return nil }
        let city = try? await CLGeocoder().reverseGeocodeLocation(location).first?.locality
        // About 1 km: city-level, never a street address.
        let round2 = { (v: Double) in (v * 100).rounded() / 100 }
        return Place(city: city, latitude: round2(location.coordinate.latitude), longitude: round2(location.coordinate.longitude))
    }

    private func resolve(_ location: CLLocation?) {
        let continuations = waiting
        waiting = []
        continuations.forEach { $0.resume(returning: location) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        let last = locations.last
        Task { @MainActor in self.resolve(last) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.resolve(nil) }
    }
}

// MARK: - Motion

/// Guesses a missing night from when the phone sat still. The phone's motion chip keeps
/// about 7 days of history even when no app is running.
enum SleepMotion {
    struct Span { var start: Date; var end: Date; var still: Bool }

    static let manager = CMMotionActivityManager()

    static var statusText: String {
        guard CMMotionActivityManager.isActivityAvailable() else { return "Not available" }
        switch CMMotionActivityManager.authorizationStatus() {
        case .authorized: return "Allowed"
        case .denied: return "Turned off"
        case .restricted: return "Restricted"
        default: return "Not set up"
        }
    }

    static var isAuthorized: Bool { CMMotionActivityManager.authorizationStatus() == .authorized }

    static func activities(from start: Date, to end: Date) async -> [CMMotionActivity] {
        guard CMMotionActivityManager.isActivityAvailable() else { return [] }
        return await withCheckedContinuation { continuation in
            manager.queryActivityStarting(from: start, to: end, to: .main) { activities, _ in
                continuation.resume(returning: activities ?? [])
            }
        }
    }

    /// The first query shows the Motion & Fitness permission prompt.
    static func requestAccess() async {
        _ = await activities(from: .now.addingTimeInterval(-600), to: .now)
    }

    static func spans(_ activities: [CMMotionActivity], until end: Date) -> [Span] {
        let sorted = activities.sorted { $0.startDate < $1.startDate }
        return sorted.enumerated().map { i, a in
            Span(start: a.startDate, end: i + 1 < sorted.count ? sorted[i + 1].startDate : end,
                 still: a.stationary && !a.walking && !a.running && !a.cycling && !a.automotive)
        }
    }

    /// The longest still stretch between 6 PM and 1 PM the next day, if it looks like a night.
    /// Short movement between midnight and 6 AM (a bathroom trip) is bridged.
    static func guess(nightStart evening: Date, spans: [Span], tz: TimeZone) -> Segment? {
        let windowEnd = evening.addingTimeInterval(19 * 3600)
        let still = spans
            .filter { $0.still && $0.end > evening && $0.start < windowEnd }
            .map { Span(start: max($0.start, evening), end: min($0.end, windowEnd), still: true) }
        var blocks: [Span] = []
        for s in still {
            if var last = blocks.last {
                let gap = s.start.timeIntervalSince(last.end)
                let early = SleepRules.minuteOfDay(last.end, tz) < 6 * 60
                if gap <= 60 || (gap <= 15 * 60 && early) {
                    last.end = max(last.end, s.end)
                    blocks[blocks.count - 1] = last
                    continue
                }
            }
            blocks.append(s)
        }
        guard let best = blocks.max(by: { $0.end.timeIntervalSince($0.start) < $1.end.timeIntervalSince($1.start) }),
              best.end.timeIntervalSince(best.start) >= SleepRules.minimumInBed,
              best.start > evening, best.end < windowEnd,
              SleepRules.isBedtimeWindow(best.start, tz)
        else { return nil }
        return Segment(start: best.start, end: best.end)
    }
}

// MARK: - Notifications

enum SleepNotifier {
    static func requestAccess() async {
        _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert])
    }

    static func statusText() async -> String {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "Allowed"
        case .denied: return "Turned off"
        default: return "Not set up"
        }
    }

    /// No sound. `quiet` ones go straight to Notification Center without lighting the screen.
    static func post(_ title: String, _ body: String, quiet: Bool = false) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.interruptionLevel = quiet ? .passive : .active
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
    }
}
