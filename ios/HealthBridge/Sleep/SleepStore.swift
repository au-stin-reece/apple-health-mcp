import Foundation
import Observation

// Sleep tracking's notebook: the night in progress, finished nights waiting to be
// saved or uploaded, and an activity log.
//
// It's a JSON file in the app's own storage, protected "until first unlock": once
// you've unlocked the phone after a restart, it stays readable while locked. That's
// what lets the dock and alarm actions work from the lock screen. (Files in iCloud
// Drive are sealed while locked, which is why the old Shortcuts version failed.)

struct SleepActivity: Codable, Identifiable, Equatable {
    var id = UUID()
    var at: Date
    var message: String
}

struct SleepData: Codable {
    var engine = SleepEngine()
    var finished: [FinishedNight] = []
    var activity: [SleepActivity] = []
    /// The first night sleep tracking ran, so earlier nights aren't reported as missing.
    var trackingSinceNight: String?
    /// Missing nights already reported to the server.
    var reportedMissing: [String] = []
}

@MainActor
@Observable
final class SleepStore {
    static let shared = SleepStore()

    private(set) var data = SleepData()
    private let url: URL
    private var unreadable = false

    init(url: URL = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("sleep.json")) {
        self.url = url
        load()
    }

    func load() {
        guard FileManager.default.fileExists(atPath: url.path) else { unreadable = false; return }
        do {
            data = try Self.decoder.decode(SleepData.self, from: Data(contentsOf: url))
            unreadable = false
        } catch {
            // Usually: the phone restarted and hasn't been unlocked yet. Don't overwrite.
            unreadable = true
        }
    }

    @discardableResult
    func update(_ change: (inout SleepData) -> Void) -> Bool {
        if unreadable { load() }
        guard !unreadable else { return false }
        var copy = data
        change(&copy)
        copy.finished = Array(copy.finished.sorted { $0.bedtime > $1.bedtime }.prefix(120))
        copy.activity = Array(copy.activity.suffix(300))
        copy.reportedMissing = Array(copy.reportedMissing.suffix(60))
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Self.encoder.encode(copy).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            data = copy
            return true
        } catch {
            return false
        }
    }

    func log(_ message: String, at date: Date = .now) {
        update { $0.activity.append(SleepActivity(at: date, message: message)) }
    }

    private static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.dateEncodingStrategy = .iso8601
        return e
    }()

    private static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .iso8601
        return d
    }()
}
