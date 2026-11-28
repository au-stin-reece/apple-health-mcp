import HealthKit

// HealthKit stores workout types as numbers. The server wants readable names,
// matching the list in `src/store.ts`.
extension HKWorkoutActivityType {
    var serverName: String {
        switch self {
        case .running: return "running"
        case .walking: return "walking"
        case .hiking: return "hiking"
        case .cycling: return "cycling"
        case .handCycling: return "hand_cycling"
        case .swimming: return "swimming"
        case .traditionalStrengthTraining: return "traditional_strength_training"
        case .functionalStrengthTraining: return "functional_strength_training"
        case .coreTraining: return "core_training"
        case .highIntensityIntervalTraining: return "high_intensity_interval_training"
        case .crossTraining: return "cross_training"
        case .mixedCardio: return "mixed_cardio"
        case .elliptical: return "elliptical"
        case .rowing: return "rowing"
        case .stairClimbing: return "stair_climbing"
        case .stairs: return "stairs"
        case .jumpRope: return "jump_rope"
        case .cardioDance, .socialDance: return "dance"
        case .yoga: return "yoga"
        case .pilates: return "pilates"
        case .flexibility: return "flexibility"
        case .cooldown: return "cooldown"
        case .mindAndBody: return "mind_and_body"
        case .basketball: return "basketball"
        case .soccer: return "soccer"
        case .tennis: return "tennis"
        case .pickleball: return "pickleball"
        case .golf: return "golf"
        case .boxing: return "boxing"
        case .martialArts: return "martial_arts"
        case .climbing: return "climbing"
        default: return "other_\(rawValue)"
        }
    }
}
