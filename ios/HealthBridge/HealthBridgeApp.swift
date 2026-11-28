import SwiftUI
import UIKit

@main
struct HealthBridgeApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate

    var body: some Scene {
        WindowGroup {
            ContentView()
        }
    }
}

// Runs when the app launches, even when iOS launches it in the background to
// deliver new Health data.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        BackgroundSync.registerRefreshTask()
        if HealthReader.isAvailable && SyncState.askedForHealthAccess {
            BackgroundSync.startObserving()
        }
        BackgroundSync.scheduleRefresh()
        return true
    }
}
