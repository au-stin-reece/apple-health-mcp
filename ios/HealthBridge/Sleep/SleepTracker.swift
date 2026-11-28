import Foundation

// Runs sleep tracking: takes dock, undock and alarm events from the Shortcuts actions,
// applies the rules (SleepEngine), and then does the follow-up work:
//   - a notification when a night is logged
//   - saving the night to Apple Health (In Bed blocks, Awake gaps)
//   - uploading it, with its raw events and city, to the server
//   - on each sync: reporting missing nights (with a motion guess) and applying
//     Grok Bot's corrections to Apple Health. The server's version always wins.

@MainActor
final class SleepTracker {
    static let shared = SleepTracker()

    var store = SleepStore.shared
    var health = SleepHealth.shared
    var location = SleepLocation.shared

    private static let isoFormatter: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()
    private func iso(_ d: Date) -> String { Self.isoFormatter.string(from: d) }

    // MARK: Events from the Shortcuts actions

    func handle(_ kind: SleepEvent.Kind, at now: Date = .now, tz: TimeZone = .current) async {
        store.load()
        var engine = store.data.engine
        let outcomes: [SleepOutcome]
        switch kind {
        case .dock: outcomes = engine.dock(at: now, tz: tz)
        case .undock: outcomes = engine.undock(at: now, tz: tz)
        case .alarm: outcomes = engine.alarm(at: now, tz: tz)
        }
        let label = ["dock": "On charger", "undock": "Off charger", "alarm": "Alarm stopped"][kind.rawValue] ?? kind.rawValue
        let saved = store.update { data in
            data.engine = engine
            if data.trackingSinceNight == nil { data.trackingSinceNight = SleepRules.nightDate(bedtime: now, tz) }
        }
        if !saved {
            SleepNotifier.post("Sleep not recorded", "HealthBridge couldn't open its data. Unlock the phone once after restarting.")
            return
        }
        await apply(outcomes, label: label, at: now)

        // Bedtime: note roughly where you are (city-level), without holding up the action for long.
        if outcomes.contains(where: { if case .started = $0 { return true }; if case .restartedWhileGettingReady = $0 { return true }; return false }),
           let place = await location.currentPlace(timeout: 10) {
            store.update { $0.engine.open?.place = place }
        }
        await commitReadyNights(now: now)
        if let held = store.data.engine.reopenable?.holdUntil {
            BackgroundSync.scheduleRefresh(at: held.addingTimeInterval(60))
        }
    }

    private func apply(_ outcomes: [SleepOutcome], label: String, at now: Date) async {
        for outcome in outcomes {
            switch outcome {
            case .started(let t):
                store.log("\(label): bedtime \(clock(t))", at: now)
            case .restartedWhileGettingReady(let t):
                store.log("\(label): still getting ready, bedtime moved to \(clock(t))", at: now)
            case .continued:
                store.log("\(label): back within 20 minutes, the night continues", at: now)
            case .newSegment(let gap):
                store.log("\(label): back after \(Int(gap / 60)) min up, a new block of the same night", at: now)
            case .pickedUp:
                store.log("\(label): picked up, the night stays open for now", at: now)
            case .finished(let night):
                store.update { $0.finished.append(night) }
                let gaps = night.awakeGaps.count
                let summary = "\(clock(night.bedtime)) to \(clock(night.wake))" + (gaps > 0 ? ", up \(gaps)x in the night" : "")
                store.log("\(label): logged \(duration(night.timeInBed)) in bed (\(summary))", at: now)
                SleepNotifier.post("Logged \(duration(night.timeInBed)) in bed", summary)
            case .resumed(let night):
                store.update { $0.finished.removeAll { $0.id == night.id } }
                store.log("\(label): back on the charger within 20 minutes, the night from \(clock(night.bedtime)) continues", at: now)
                SleepNotifier.post("Night continues", "Back on the charger, so the night from \(clock(night.bedtime)) is still going.", quiet: true)
            case .discarded(let reason):
                store.log("\(label): not logged, \(reason)", at: now)
            case .ignored(let reason):
                store.log("\(label): \(reason)", at: now)
            }
        }
    }

    // MARK: Saving and uploading

    /// Saves finished nights to Health and uploads them, once they can no longer be reopened.
    /// Runs after every event and every sync, and retries anything that failed.
    func commitReadyNights(now: Date = .now, client: ServerClient? = nil) async {
        // Close a night that has waited long enough (picked up overnight and never put back).
        store.load()
        var engine = store.data.engine
        let closed = engine.tick(now: now)
        if engine != store.data.engine, store.update({ $0.engine = engine }) {
            await apply(closed, label: "Later check", at: now)
        }
        for night in store.data.finished where !night.isHeld(at: now) && !night.savedToHealth {
            do {
                try await health.write(nightDate: night.nightDate, timeZoneID: night.timeZoneID, segments: night.segments)
                mark(night.id) { $0.savedToHealth = true }
            } catch {
                store.log("Night of \(night.nightDate) not in Apple Health yet: \(error.localizedDescription)")
            }
        }
        let ready = store.data.finished.filter { !$0.isHeld(at: now) && !$0.uploaded }
        guard !ready.isEmpty, let client = client ?? (try? ServerClient(settings: AppSettings())) else { return }
        do {
            _ = try await client.uploadSleep(ready.map(upload))
            for night in ready { mark(night.id) { $0.uploaded = true } }
        } catch {
            store.log("Couldn't upload sleep yet: \(SyncEngine.describe(error))")
        }
    }

    private func mark(_ id: UUID, _ change: (inout FinishedNight) -> Void) {
        store.update { data in
            if let i = data.finished.firstIndex(where: { $0.id == id }) { change(&data.finished[i]) }
        }
    }

    func upload(_ n: FinishedNight) -> NightUpload {
        NightUpload(
            nightDate: n.nightDate, status: "logged", timeZone: n.timeZoneID,
            bedtime: iso(n.bedtime), wake: iso(n.wake), endedBy: n.endedBy.rawValue,
            segments: n.segments.map { SegmentUpload(start: iso($0.start), end: iso($0.end)) },
            events: n.events.map { EventUpload(at: iso($0.at), kind: $0.kind.rawValue, note: $0.note) },
            pickupsCount: n.pickups, pickupsMinutes: (n.pickupSeconds / 60).rounded(),
            city: n.place?.city, latitude: n.place?.latitude, longitude: n.place?.longitude, guess: nil
        )
    }

    // MARK: Sync with the server (called by SyncEngine)

    func sync(client: ServerClient, now: Date = .now) async {
        await commitReadyNights(now: now, client: client)
        await reportMissingNights(client: client, now: now)
        await applyCorrections(client: client)
    }

    /// Nights since tracking began with no record, each with a motion-based guess when there is one.
    /// A night counts as missing from noon the next day.
    func reportMissingNights(client: ServerClient, now: Date) async {
        guard let since = store.data.trackingSinceNight else { return }
        let tz = TimeZone.current
        let cal = SleepRules.calendar(tz)
        let logged = Set(store.data.finished.map(\.nightDate))
        let openNight = store.data.engine.open.map { SleepRules.nightDate(bedtime: $0.bedtime, $0.timeZone) }
        let motionStart = now.addingTimeInterval(-7 * 24 * 3600)
        let activities = SleepMotion.isAuthorized ? await SleepMotion.activities(from: motionStart, to: now) : []
        let spans = SleepMotion.spans(activities, until: now)

        var uploads: [NightUpload] = []
        for daysAgo in 1...7 {
            guard let day = cal.date(byAdding: .day, value: -daysAgo, to: cal.startOfDay(for: now)) else { continue }
            let date = SleepRules.nightDate(bedtime: day.addingTimeInterval(18 * 3600), tz)
            let noonAfter = cal.date(byAdding: .hour, value: 36, to: day)!
            guard date >= since, now >= noonAfter, !logged.contains(date), date != openNight,
                  !store.data.reportedMissing.contains(date) else { continue }
            let evening = day.addingTimeInterval(18 * 3600)
            let guess = evening >= motionStart ? SleepMotion.guess(nightStart: evening, spans: spans, tz: tz) : nil
            uploads.append(NightUpload(
                nightDate: date, status: guess == nil ? "missing" : "guessed", timeZone: tz.identifier,
                bedtime: nil, wake: nil, endedBy: nil, segments: [], events: [], pickupsCount: 0, pickupsMinutes: 0,
                city: nil, latitude: nil, longitude: nil,
                guess: guess.map { GuessUpload(bedtime: iso($0.start), wake: iso($0.end)) }
            ))
        }
        guard !uploads.isEmpty else { return }
        do {
            _ = try await client.uploadSleep(uploads)
            store.update { $0.reportedMissing += uploads.map(\.nightDate) }
            store.log("Reported \(uploads.count) night(s) with no record, for Grok Bot to ask about")
        } catch {
            store.log("Couldn't report missing nights yet: \(SyncEngine.describe(error))")
        }
    }

    /// Rewrites Apple Health for nights Grok Bot corrected. Deleting needs the phone
    /// unlocked, so a correction waits on the server until a sync succeeds.
    func applyCorrections(client: ServerClient) async {
        guard health.canWrite, let pending = try? await client.pendingSleep(), !pending.isEmpty else { return }
        let parse = ISO8601DateFormatter()
        parse.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let parsePlain = ISO8601DateFormatter()
        for night in pending {
            do {
                try await health.delete(nightDate: night.nightDate)
                if night.status == "logged" {
                    let segments = night.segments.compactMap { s -> Segment? in
                        guard let a = parse.date(from: s.start) ?? parsePlain.date(from: s.start),
                              let b = parse.date(from: s.end) ?? parsePlain.date(from: s.end) else { return nil }
                        return Segment(start: a, end: b)
                    }
                    try await health.write(nightDate: night.nightDate, timeZoneID: night.timeZone, segments: segments)
                }
                try await client.sleepApplied(nightDate: night.nightDate, revision: night.revision)
                store.log("Applied Grok Bot's correction to the night of \(night.nightDate)")
            } catch {
                store.log("Correction for \(night.nightDate) will retry: \(error.localizedDescription)")
            }
        }
    }

    // MARK: Formatting

    func clock(_ d: Date) -> String { d.formatted(date: .omitted, time: .shortened) }

    func duration(_ seconds: TimeInterval) -> String {
        let m = Int((seconds / 60).rounded())
        return "\(m / 60)h \(m % 60)m"
    }
}
