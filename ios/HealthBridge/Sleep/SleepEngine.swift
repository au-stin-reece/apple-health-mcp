import Foundation

// The rules that turn dock, undock and alarm events into nights.
//
// Plain values and no side effects (no Health, no network), so every rule can be
// tested on its own. SleepTracker feeds events in and acts on the outcomes.
//
// The rules, in words:
//   - Bedtime is when the phone goes on the charger between 5 PM and 5 AM.
//   - Getting ready: picking it up again within the first hour and re-docking moves
//     bedtime to the re-dock.
//   - Once settled, a pickup of up to 20 minutes doesn't count as getting up.
//   - A longer pickup in the night (back within 90 minutes, before 5 AM) splits the
//     night into two in-bed blocks with an awake gap between them.
//   - Stopping the alarm ends the night for sure. Otherwise the last undock does,
//     held for 20 minutes in case the phone goes back on the dock.
//   - A night needs at least 3 hours in bed and at most 14 hours from start to end.

enum SleepRules {
    static let redockGrace: TimeInterval = 20 * 60
    static let settleIn: TimeInterval = 60 * 60
    static let maxAwakeGap: TimeInterval = 90 * 60
    static let windowStartMinute = 17 * 60   // 5 PM
    static let windowEndMinute = 5 * 60      // 5 AM
    static let minimumInBed: TimeInterval = 3 * 3600
    static let maximumSpan: TimeInterval = 14 * 3600

    static func calendar(_ tz: TimeZone) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = tz
        return c
    }

    static func minuteOfDay(_ date: Date, _ tz: TimeZone) -> Int {
        let c = calendar(tz).dateComponents([.hour, .minute], from: date)
        return (c.hour ?? 0) * 60 + (c.minute ?? 0)
    }

    static func isBedtimeWindow(_ date: Date, _ tz: TimeZone) -> Bool {
        let m = minuteOfDay(date, tz)
        return m >= windowStartMinute || m < windowEndMinute
    }

    /// "2026-11-24": the evening a night started (local date of bedtime minus 12 hours).
    static func nightDate(bedtime: Date, _ tz: TimeZone) -> String {
        let c = calendar(tz).dateComponents([.year, .month, .day], from: bedtime.addingTimeInterval(-12 * 3600))
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

struct Segment: Codable, Equatable {
    var start: Date
    var end: Date
    var duration: TimeInterval { end.timeIntervalSince(start) }
}

struct SleepEvent: Codable, Equatable {
    enum Kind: String, Codable { case dock, undock, alarm }
    var at: Date
    var kind: Kind
    var note: String?
}

enum WakeTrigger: String, Codable {
    case alarm      // stopped the alarm: final
    case charger    // took the phone off the dock
}

struct Place: Codable, Equatable {
    var city: String?
    var latitude: Double
    var longitude: Double
}

/// A night that's still going.
struct OpenNight: Codable, Equatable {
    var id = UUID()
    var timeZoneID: String
    var segments: [Segment] = []   // finished in-bed blocks
    var dockedSince: Date?         // the current block, if the phone is on the dock now
    var lastUndock: Date?
    var events: [SleepEvent] = []
    var pickups = 0
    var pickupSeconds: TimeInterval = 0
    var place: Place?

    var timeZone: TimeZone { TimeZone(identifier: timeZoneID) ?? .current }
    var bedtime: Date { segments.first?.start ?? dockedSince ?? .distantPast }
}

/// A finished night, waiting to be (or already) saved to Health and uploaded.
struct FinishedNight: Codable, Equatable, Identifiable {
    var id: UUID
    var nightDate: String
    var timeZoneID: String
    var segments: [Segment]
    var endedBy: WakeTrigger
    var events: [SleepEvent]
    var pickups: Int
    var pickupSeconds: TimeInterval
    var place: Place?
    /// Nights ended by taking the phone off the dock can still be reopened until this time.
    var holdUntil: Date?
    var savedToHealth = false
    var uploaded = false

    var bedtime: Date { segments.first!.start }
    var wake: Date { segments.last!.end }
    var timeInBed: TimeInterval { segments.reduce(0) { $0 + $1.duration } }
    var awakeGaps: [Segment] { zip(segments, segments.dropFirst()).map { Segment(start: $0.end, end: $1.start) } }
    var timeZone: TimeZone { TimeZone(identifier: timeZoneID) ?? .current }
    func isHeld(at now: Date) -> Bool { holdUntil.map { now < $0 } ?? false }
}

enum SleepOutcome: Equatable {
    case started(Date)
    case restartedWhileGettingReady(Date)
    case continued                  // short pickup, same block
    case newSegment(gap: TimeInterval)
    case pickedUp                   // off the dock; the night may continue
    case finished(FinishedNight)
    case resumed(FinishedNight)     // back on the dock soon after a night ended
    case discarded(String)
    case ignored(String)
}

struct SleepEngine: Codable, Equatable {
    var open: OpenNight?
    /// The last night ended by an undock, while it can still be reopened.
    var reopenable: FinishedNight?

    // MARK: Events

    mutating func dock(at t: Date, tz: TimeZone) -> [SleepOutcome] {
        var out = tick(now: t)
        let event = SleepEvent(at: t, kind: .dock)

        if var night = open {
            guard night.dockedSince == nil, let undock = night.lastUndock else {
                return out + [.ignored("already on the charger")]
            }
            night.events.append(event)
            let gap = t.timeIntervalSince(undock)
            let settled = undock.timeIntervalSince(night.bedtime) >= SleepRules.settleIn
            if !settled {
                // Still getting ready for bed: the later dock is the real bedtime.
                var restarted = OpenNight(timeZoneID: tz.identifier, dockedSince: t, events: night.events, place: night.place)
                restarted.events[restarted.events.count - 1].note = "bedtime moved: re-docked while getting ready"
                open = restarted
                return out + [.restartedWhileGettingReady(t)]
            }
            if gap <= SleepRules.redockGrace, let last = night.segments.popLast() {
                night.dockedSince = last.start
                night.lastUndock = nil
                night.pickups += 1
                night.pickupSeconds += gap
                open = night
                return out + [.continued]
            }
            if gap <= SleepRules.maxAwakeGap, SleepRules.isBedtimeWindow(t, tz) {
                night.dockedSince = t
                night.lastUndock = nil
                night.pickups += 1
                night.pickupSeconds += gap
                open = night
                return out + [.newSegment(gap: gap)]
            }
            out += finish(night, endedBy: .charger, now: t)
        }

        if let previous = reopenable, previous.endedBy == .charger, t.timeIntervalSince(previous.wake) <= SleepRules.redockGrace {
            var segments = previous.segments
            let last = segments.removeLast()
            open = OpenNight(
                id: previous.id, timeZoneID: previous.timeZoneID, segments: segments, dockedSince: last.start,
                events: previous.events + [event], pickups: previous.pickups + 1,
                pickupSeconds: previous.pickupSeconds + t.timeIntervalSince(previous.wake), place: previous.place
            )
            reopenable = nil
            return out + [.resumed(previous)]
        }

        guard SleepRules.isBedtimeWindow(t, tz) else { return out + [.ignored("outside 5 PM to 5 AM, so not a bedtime")] }
        open = OpenNight(timeZoneID: tz.identifier, dockedSince: t, events: [event])
        return out + [.started(t)]
    }

    mutating func undock(at t: Date, tz: TimeZone) -> [SleepOutcome] {
        var out = tick(now: t)
        guard var night = open, let since = night.dockedSince else { return out + [.ignored("no night in progress")] }
        night.events.append(SleepEvent(at: t, kind: .undock))
        night.segments.append(Segment(start: since, end: t))
        night.dockedSince = nil
        night.lastUndock = t
        open = night

        let settled = t.timeIntervalSince(night.bedtime) >= SleepRules.settleIn
        let couldComeBack = SleepRules.isBedtimeWindow(t.addingTimeInterval(SleepRules.maxAwakeGap), night.timeZone)
        if !settled || couldComeBack { return out + [.pickedUp] }
        out += finish(night, endedBy: .charger, now: t, hold: true)
        return out
    }

    mutating func alarm(at t: Date, tz: TimeZone) -> [SleepOutcome] {
        var out = tick(now: t)
        guard var night = open else { return out + [.ignored("no night in progress")] }
        if let since = night.dockedSince {
            night.segments.append(Segment(start: since, end: t))
            night.dockedSince = nil
            night.events.append(SleepEvent(at: t, kind: .alarm))
        } else {
            // Off the dock when the alarm went off: the night ended at the pickup.
            night.events.append(SleepEvent(at: t, kind: .alarm, note: "phone was off the charger; night ends at the pickup"))
        }
        out += finish(night, endedBy: .alarm, now: t)
        return out
    }

    /// Closes things that have waited long enough. Run before every event and on every sync.
    mutating func tick(now: Date) -> [SleepOutcome] {
        var out: [SleepOutcome] = []
        if let held = reopenable, !held.isHeld(at: now) { reopenable = nil }
        guard let night = open else { return out }
        if night.dockedSince == nil, let undock = night.lastUndock, now.timeIntervalSince(undock) > SleepRules.maxAwakeGap {
            out += finish(night, endedBy: .charger, now: now)
        } else if let since = night.dockedSince, now.timeIntervalSince(night.bedtime) > SleepRules.maximumSpan, now > since {
            open = nil
            out.append(.discarded("on the charger for over 14 hours, so there's no wake-up to measure"))
        }
        return out
    }

    // MARK: Finishing

    private mutating func finish(_ night: OpenNight, endedBy: WakeTrigger, now: Date, hold: Bool = false) -> [SleepOutcome] {
        open = nil
        let inBed = night.segments.reduce(0) { $0 + $1.duration }
        guard let first = night.segments.first, let last = night.segments.last else { return [.discarded("nothing recorded")] }
        if inBed < SleepRules.minimumInBed {
            return [.discarded("only \(Int(inBed / 60)) minutes in bed (needs 3 hours)")]
        }
        if last.end.timeIntervalSince(first.start) > SleepRules.maximumSpan {
            return [.discarded("over 14 hours from bedtime to wake")]
        }
        let finished = FinishedNight(
            id: night.id,
            nightDate: SleepRules.nightDate(bedtime: first.start, night.timeZone),
            timeZoneID: night.timeZoneID,
            segments: night.segments,
            endedBy: endedBy,
            events: night.events,
            pickups: night.pickups,
            pickupSeconds: night.pickupSeconds,
            place: night.place,
            holdUntil: hold ? last.end.addingTimeInterval(SleepRules.redockGrace) : nil
        )
        if hold { reopenable = finished }
        return [.finished(finished)]
    }
}
