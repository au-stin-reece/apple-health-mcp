import Foundation

// Talking to the health-bridge server. The shapes below match the JSON that
// `POST /api/ingest` expects (see the server's README).

struct DailyValue: Codable, Equatable {
    let date: String   // "2026-11-22", in the phone's time zone
    let metric: String
    let value: Double
}

struct WorkoutUpload: Codable {
    let id: String
    let activityType: String
    let start: String
    let end: String
    let durationS: Double
    let distanceM: Double?
    let energyKcal: Double?
    let avgHeartRate: Double?
    let maxHeartRate: Double?
    let source: String?
}

struct IngestPayload: Codable {
    var daily: [DailyValue] = []
    var workouts: [WorkoutUpload] = []
    var deletedWorkoutIds: [String] = []
    var replace: ReplaceRange? = nil
}

// Clears these metrics for the date range before saving (used once to re-file sleep).
struct ReplaceRange: Codable {
    let metrics: [String]
    let start: String
    let end: String
}

// ---- Sleep (POST /api/sleep, GET /api/sleep/pending, POST /api/sleep/applied) ----

struct SegmentUpload: Codable, Equatable {
    let start: String
    let end: String
}

struct EventUpload: Codable, Equatable {
    let at: String
    let kind: String
    let note: String?
}

struct GuessUpload: Codable, Equatable {
    let bedtime: String
    let wake: String
}

struct NightUpload: Codable, Equatable {
    let nightDate: String
    let status: String // logged, guessed, missing
    let timeZone: String
    let bedtime: String?
    let wake: String?
    let endedBy: String?
    let segments: [SegmentUpload]
    let events: [EventUpload]
    let pickupsCount: Int
    let pickupsMinutes: Double
    let city: String?
    let latitude: Double?
    let longitude: Double?
    let guess: GuessUpload?
}

struct SleepUploadPayload: Codable {
    let nights: [NightUpload]
}

struct SleepUploadResult: Codable {
    let ok: Bool
    let nightsSaved: Int
}

struct PendingNight: Codable {
    let nightDate: String
    let revision: Int
    let status: String
    let timeZone: String
    let segments: [SegmentUpload]
}

struct PendingNights: Codable {
    let nights: [PendingNight]
}

struct AppliedNight: Codable {
    let nightDate: String
    let revision: Int
}

struct OkResult: Codable {
    let ok: Bool
}

struct IngestResult: Codable {
    let ok: Bool
    let dailySaved: Int
    let workoutsSaved: Int
    let workoutsDeleted: Int
    let ignoredMetrics: [String]?
}

struct ServerInfo: Codable {
    let ok: Bool
    let timezone: String
    let units: String
}

enum ServerError: LocalizedError {
    case notConfigured
    case badURL
    case http(Int, String)

    var errorDescription: String? {
        switch self {
        case .notConfigured: return "Add your server address and upload key first."
        case .badURL: return "The server address doesn't look right. It should start with https://"
        case .http(401, _): return "The server rejected the upload key. Check it matches INGEST_TOKEN."
        case .http(503, let body): return "The server isn't set up yet: \(body)"
        case .http(let code, let body): return "Server error \(code): \(body.prefix(200))"
        }
    }
}

struct ServerClient {
    let baseURL: URL
    let token: String

    init(settings: AppSettings) throws {
        guard let url = settings.serverURL, !settings.uploadKey.isEmpty else { throw ServerError.notConfigured }
        self.baseURL = url
        self.token = settings.uploadKey
    }

    private static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase // durationS -> duration_s
        return e
    }()

    private static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()

    private func request(method: String, path: String = "api/ingest", body: Data? = nil) -> URLRequest {
        var req = URLRequest(url: baseURL.appending(path: path))
        req.httpMethod = method
        req.timeoutInterval = 30
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        return req
    }

    private func send<T: Decodable>(_ req: URLRequest) async throws -> T {
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw ServerError.http(status, String(decoding: data, as: UTF8.self)) }
        return try Self.decoder.decode(T.self, from: data)
    }

    // Checks the address and key without uploading anything.
    func check() async throws -> ServerInfo {
        try await send(request(method: "GET"))
    }

    func upload(_ payload: IngestPayload) async throws -> IngestResult {
        try await send(request(method: "POST", body: try Self.encoder.encode(payload)))
    }

    func uploadSleep(_ nights: [NightUpload]) async throws -> SleepUploadResult {
        try await send(request(method: "POST", path: "api/sleep", body: try Self.encoder.encode(SleepUploadPayload(nights: nights))))
    }

    func pendingSleep() async throws -> [PendingNight] {
        let result: PendingNights = try await send(request(method: "GET", path: "api/sleep/pending"))
        return result.nights
    }

    func sleepApplied(nightDate: String, revision: Int) async throws {
        let _: OkResult = try await send(request(method: "POST", path: "api/sleep/applied", body: try Self.encoder.encode(AppliedNight(nightDate: nightDate, revision: revision))))
    }
}
