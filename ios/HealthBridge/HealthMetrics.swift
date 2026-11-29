import HealthKit

// The Apple Health measurements we read, and the name + unit the server expects
// for each. These must match `src/metrics.ts` on the server.

enum DailyCombine {
    case sum      // add up the day (steps, calories)
    case average  // average over the day (resting heart rate)
    case latest   // last reading of the day (weight)
}

struct QuantityMetric {
    let key: String                          // name on the server
    let identifier: HKQuantityTypeIdentifier // name in HealthKit
    let unit: HKUnit                         // unit the server stores
    let combine: DailyCombine
    var scale: Double = 1                    // e.g. HealthKit's 0.22 body fat -> 22 %

    var type: HKQuantityType { HKQuantityType(identifier) }
}

enum HealthMetrics {
    static let bpm = HKUnit.count().unitDivided(by: .minute())

    static let quantities: [QuantityMetric] = [
        QuantityMetric(key: "steps", identifier: .stepCount, unit: .count(), combine: .sum),
        QuantityMetric(key: "walking_running_distance", identifier: .distanceWalkingRunning, unit: .meterUnit(with: .kilo), combine: .sum),
        QuantityMetric(key: "active_energy", identifier: .activeEnergyBurned, unit: .kilocalorie(), combine: .sum),
        QuantityMetric(key: "exercise_minutes", identifier: .appleExerciseTime, unit: .minute(), combine: .sum),
        QuantityMetric(key: "dietary_energy", identifier: .dietaryEnergyConsumed, unit: .kilocalorie(), combine: .sum),
        QuantityMetric(key: "dietary_protein", identifier: .dietaryProtein, unit: .gram(), combine: .sum),
        QuantityMetric(key: "dietary_carbs", identifier: .dietaryCarbohydrates, unit: .gram(), combine: .sum),
        QuantityMetric(key: "dietary_fat", identifier: .dietaryFatTotal, unit: .gram(), combine: .sum),
        QuantityMetric(key: "resting_heart_rate", identifier: .restingHeartRate, unit: bpm, combine: .average),
        QuantityMetric(key: "heart_rate_variability", identifier: .heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), combine: .average),
        QuantityMetric(key: "vo2_max", identifier: .vo2Max, unit: HKUnit(from: "ml/kg*min"), combine: .latest),
        QuantityMetric(key: "weight", identifier: .bodyMass, unit: .gramUnit(with: .kilo), combine: .latest),
        QuantityMetric(key: "body_fat_percentage", identifier: .bodyFatPercentage, unit: .percent(), combine: .latest, scale: 100),
    ]

    static let sleep = HKCategoryType(.sleepAnalysis)
    static let heartRate = HKQuantityType(.heartRate) // needed for workout heart-rate stats
    // Workout distance comes from whichever of these the workout recorded.
    static let workoutDistanceTypes: [HKQuantityTypeIdentifier] = [.distanceWalkingRunning, .distanceCycling, .distanceSwimming, .distanceWheelchair, .distanceDownhillSnowSports]

    // Everything we ask permission to read.
    static var readTypes: Set<HKObjectType> {
        var types = Set<HKObjectType>(quantities.map(\.type))
        types.insert(sleep)
        types.insert(heartRate)
        types.formUnion(workoutDistanceTypes.map { HKQuantityType($0) })
        types.insert(HKObjectType.workoutType())
        return types
    }
}
