import Foundation
import Security

// Where the app remembers things.
//   - The upload key is a secret, so it goes in the Keychain (the iPhone's safe for passwords).
//   - Everything else goes in UserDefaults (a simple notebook the app keeps).

struct AppSettings {
    private static let defaults = UserDefaults.standard

    var serverAddress: String {
        get { Self.defaults.string(forKey: "serverAddress") ?? "" }
        nonmutating set { Self.defaults.set(newValue.trimmingCharacters(in: .whitespacesAndNewlines), forKey: "serverAddress") }
    }

    var uploadKey: String {
        get { Keychain.read("uploadKey") ?? "" }
        nonmutating set { Keychain.write("uploadKey", newValue.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }

    var serverURL: URL? {
        guard let url = URL(string: serverAddress), let scheme = url.scheme, ["https", "http"].contains(scheme), url.host != nil else { return nil }
        return url
    }

    var isConfigured: Bool { serverURL != nil && !uploadKey.isEmpty }
}

// Progress the sync has made, so each sync only sends what's new.
enum SyncState {
    private static let defaults = UserDefaults.standard

    // The last day whose daily totals were uploaded (YYYY-MM-DD).
    static var dailyUploadedThrough: String? {
        get { defaults.string(forKey: "dailyUploadedThrough") }
        set { defaults.set(newValue, forKey: "dailyUploadedThrough") }
    }

    // HealthKit's bookmark for workouts: "you've seen everything up to here".
    static var workoutAnchor: Data? {
        get { defaults.data(forKey: "workoutAnchor") }
        set { defaults.set(newValue, forKey: "workoutAnchor") }
    }

    static var lastSuccess: Date? {
        get { defaults.object(forKey: "lastSuccess") as? Date }
        set { defaults.set(newValue, forKey: "lastSuccess") }
    }

    // The last sync iOS ran on its own (not because the app was opened), so you can
    // check that automatic syncing works. Opening the app syncs too, which would
    // otherwise overwrite `lastSuccess` and hide the automatic ones.
    static var lastBackgroundSuccess: Date? {
        get { defaults.object(forKey: "lastBackgroundSuccess") as? Date }
        set { defaults.set(newValue, forKey: "lastBackgroundSuccess") }
    }

    static var lastMessage: String? {
        get { defaults.string(forKey: "lastMessage") }
        set { defaults.set(newValue, forKey: "lastMessage") }
    }

    static var lastError: String? {
        get { defaults.string(forKey: "lastError") }
        set { defaults.set(newValue, forKey: "lastError") }
    }

    // Sleep used to be filed under the day you woke up; now it's the evening it started.
    // This is set once all sleep history has been re-sent the new way.
    static var sleepRefiled: Bool {
        get { defaults.bool(forKey: "sleepRefiledToEvening") }
        set { defaults.set(newValue, forKey: "sleepRefiledToEvening") }
    }

    static var askedForHealthAccess: Bool {
        get { defaults.bool(forKey: "askedForHealthAccess") }
        set { defaults.set(newValue, forKey: "askedForHealthAccess") }
    }

    // Forget progress so the next sync re-uploads all history (e.g. after switching servers).
    static func reset() {
        dailyUploadedThrough = nil
        workoutAnchor = nil
        lastSuccess = nil
        lastMessage = nil
        lastError = nil
    }
}

enum Keychain {
    private static let service = "health-bridge"

    private static func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    static func write(_ account: String, _ value: String) {
        SecItemDelete(query(account) as CFDictionary)
        guard !value.isEmpty else { return }
        var item = query(account)
        item[kSecValueData as String] = Data(value.utf8)
        // Readable in the background once the phone has been unlocked after restarting.
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }

    static func read(_ account: String) -> String? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &result) == errSecSuccess, let data = result as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
