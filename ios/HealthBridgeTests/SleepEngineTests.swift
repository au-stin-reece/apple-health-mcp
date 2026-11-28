import XCTest
@testable import HealthBridge

/// Whole nights played through the sleep rules, the way your dock and alarm would.
final class SleepEngineTests: XCTestCase {
    let la = TimeZone(identifier: "America/Los_Angeles")!

    /// Nov `day`, `hour`:`minute` in Los Angeles.
    func t(_ day: Int, _ hour: Int, _ minute: Int = 0, tz: TimeZone? = nil) -> Date {
        SleepRules.calendar(tz ?? la).date(from: DateComponents(year: 2026, month: 11, day: day, hour: hour, minute: minute))!
    }

    func finished(_ outcomes: [SleepOutcome]) -> FinishedNight? {
        for o in outcomes { if case .finished(let n) = o { return n } }
        return nil
    }

    func testNormalNightEndedByAlarm() {
        var e = SleepEngine()
        XCTAssertEqual(e.dock(at: t(20, 23, 10), tz: la), [.started(t(20, 23, 10))])
        let night = finished(e.alarm(at: t(21, 6, 50), tz: la))!
        XCTAssertEqual(night.nightDate, "2026-11-20")
        XCTAssertEqual(night.bedtime, t(20, 23, 10))
        XCTAssertEqual(night.wake, t(21, 6, 50))
        XCTAssertEqual(night.endedBy, .alarm)
        XCTAssertNil(night.holdUntil)
        XCTAssertNil(e.open)
    }

    func testGettingReadyMovesBedtime() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 22, 30), tz: la)      // docked during skincare
        _ = e.undock(at: t(20, 22, 45), tz: la)    // picked back up
        XCTAssertEqual(e.dock(at: t(20, 22, 50), tz: la), [.restartedWhileGettingReady(t(20, 22, 50))])
        XCTAssertEqual(finished(e.alarm(at: t(21, 7), tz: la))?.bedtime, t(20, 22, 50))
    }

    func testLongScrollInBedMovesBedtime() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 22, 30), tz: la)
        _ = e.undock(at: t(20, 22, 45), tz: la)
        _ = e.dock(at: t(21, 0, 10), tz: la)       // an hour and a half of scrolling, then lights out
        XCTAssertEqual(finished(e.alarm(at: t(21, 7), tz: la))?.bedtime, t(21, 0, 10))
    }

    func testCheckingTheTimeAtNightChangesNothing() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23), tz: la)
        XCTAssertEqual(e.undock(at: t(21, 2), tz: la), [.pickedUp])
        XCTAssertEqual(e.dock(at: t(21, 2, 4), tz: la), [.continued])
        let night = finished(e.alarm(at: t(21, 7), tz: la))!
        XCTAssertEqual(night.segments, [Segment(start: t(20, 23), end: t(21, 7))])
        XCTAssertEqual(night.pickups, 1)
        XCTAssertEqual(night.pickupSeconds, TimeInterval(4 * 60))
    }

    func testUpInTheNightSplitsIntoTwoBlocks() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23), tz: la)
        _ = e.undock(at: t(21, 2, 30), tz: la)
        XCTAssertEqual(e.dock(at: t(21, 2, 55), tz: la), [.newSegment(gap: TimeInterval(25 * 60))])
        let night = finished(e.alarm(at: t(21, 7), tz: la))!
        XCTAssertEqual(night.segments.count, 2)
        XCTAssertEqual(night.awakeGaps, [Segment(start: t(21, 2, 30), end: t(21, 2, 55))])
        XCTAssertEqual(night.timeInBed, TimeInterval(8 * 3600 - 25 * 60))
    }

    func testWeekendWakeOffTheDockWithQuickReturn() {
        var e = SleepEngine()
        _ = e.dock(at: t(21, 23, 30), tz: la)
        let first = finished(e.undock(at: t(22, 9, 15), tz: la))!
        XCTAssertEqual(first.endedBy, .charger)
        XCTAssertEqual(first.holdUntil, t(22, 9, 35))
        // Back on the dock within 20 minutes: the night continues.
        XCTAssertEqual(e.dock(at: t(22, 9, 25), tz: la), [.resumed(first)])
        let real = finished(e.undock(at: t(22, 10), tz: la))!
        XCTAssertEqual(real.id, first.id)
        XCTAssertEqual(real.bedtime, t(21, 23, 30))
        XCTAssertEqual(real.wake, t(22, 10))
        XCTAssertEqual(real.segments.count, 1)
    }

    func testRedockLongAfterWakeIsADaytimeCharge() {
        var e = SleepEngine()
        _ = e.dock(at: t(21, 23, 30), tz: la)
        _ = e.undock(at: t(22, 9, 15), tz: la)
        XCTAssertEqual(e.dock(at: t(22, 9, 45), tz: la), [.ignored("outside 5 PM to 5 AM, so not a bedtime")])
    }

    func testPickedUpOvernightAndNeverPutBack() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23), tz: la)
        _ = e.undock(at: t(21, 2, 30), tz: la)        // could still come back, so the night stays open
        XCTAssertTrue(e.tick(now: t(21, 3, 30)).isEmpty)
        let night = finished(e.tick(now: t(21, 4, 1)))!  // 90 minutes later: it ended at the pickup
        XCTAssertEqual(night.wake, t(21, 2, 30))
        XCTAssertNil(night.holdUntil)
    }

    func testEarlyFlight() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 22), tz: la)
        let night = finished(e.undock(at: t(21, 3, 45), tz: la))!
        XCTAssertEqual(night.wake, t(21, 3, 45))
    }

    func testDaytimeChargingIsIgnored() {
        var e = SleepEngine()
        XCTAssertEqual(e.dock(at: t(21, 14), tz: la), [.ignored("outside 5 PM to 5 AM, so not a bedtime")])
        XCTAssertNil(e.open)
    }

    func testLateNightUpTo5AMCounts() {
        var e = SleepEngine()
        XCTAssertEqual(e.dock(at: t(21, 4, 30), tz: la), [.started(t(21, 4, 30))])
        let night = finished(e.undock(at: t(21, 11), tz: la))!
        XCTAssertEqual(night.nightDate, "2026-11-20") // 4:30 AM Saturday is still Friday night
    }

    func testShortNightIsNotLogged() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23), tz: la)
        XCTAssertEqual(e.alarm(at: t(21, 1), tz: la), [.discarded("only 120 minutes in bed (needs 3 hours)")])
    }

    func testAlarmWhileOffTheDockEndsAtThePickup() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23), tz: la)
        _ = e.undock(at: t(21, 2, 50), tz: la)
        let night = finished(e.alarm(at: t(21, 3), tz: la))!
        XCTAssertEqual(night.wake, t(21, 2, 50))
        XCTAssertEqual(night.endedBy, .alarm)
    }

    func testNightKeepsItsOwnTimeZone() {
        let tokyo = TimeZone(identifier: "Asia/Tokyo")!
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23, tz: tokyo), tz: tokyo)
        let night = finished(e.alarm(at: t(21, 7, tz: tokyo), tz: tokyo))!
        XCTAssertEqual(night.timeZoneID, "Asia/Tokyo")
        XCTAssertEqual(night.nightDate, "2026-11-20")
    }

    func testLeftOnTheChargerForDays() {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23), tz: la)
        XCTAssertEqual(e.tick(now: t(21, 14)), [.discarded("on the charger for over 14 hours, so there's no wake-up to measure")])
    }

    func testEngineSurvivesSavingAndLoading() throws {
        var e = SleepEngine()
        _ = e.dock(at: t(20, 23), tz: la)
        _ = e.undock(at: t(21, 2, 30), tz: la)
        let encoder = JSONEncoder(); encoder.dateEncodingStrategy = .iso8601
        let decoder = JSONDecoder(); decoder.dateDecodingStrategy = .iso8601
        let back = try decoder.decode(SleepEngine.self, from: encoder.encode(e))
        XCTAssertEqual(back, e)
    }
}
