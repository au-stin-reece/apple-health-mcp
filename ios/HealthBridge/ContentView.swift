import SwiftUI

// The app's single screen: server settings, Health permission, and sync status.

@MainActor
@Observable
final class AppModel {
    var serverAddress = AppSettings().serverAddress
    var uploadKey = AppSettings().uploadKey
    var connectionMessage: String?
    var connectionOK = false
    var isSyncing = false
    var lastSuccess: Date? = SyncState.lastSuccess
    var lastBackgroundSuccess: Date? = SyncState.lastBackgroundSuccess
    var lastMessage: String? = SyncState.lastMessage
    var lastError: String? = SyncState.lastError
    var askedForHealthAccess = SyncState.askedForHealthAccess

    func saveAndTest() async {
        let settings = AppSettings()
        if settings.serverAddress != serverAddress {
            SyncState.reset() // new server: send all history again
            refreshStatus()
        }
        settings.serverAddress = serverAddress
        settings.uploadKey = uploadKey
        do {
            let info = try await ServerClient(settings: settings).check()
            connectionOK = true
            var message = "Connected. Server uses \(info.units) units."
            if info.timezone != TimeZone.current.identifier {
                message += " Heads up: the server's time zone is \(info.timezone) but this phone is in \(TimeZone.current.identifier). Set USER_TIMEZONE on the server to match."
            }
            connectionMessage = message
        } catch {
            connectionOK = false
            connectionMessage = SyncEngine.describe(error)
        }
    }

    func requestHealthAccess() async {
        do {
            try await HealthReader.shared.requestAccess()
            askedForHealthAccess = true
            BackgroundSync.startObserving()
            await syncNow()
        } catch {
            lastError = error.localizedDescription
        }
    }

    func syncNow() async {
        guard AppSettings().isConfigured, askedForHealthAccess else { return }
        isSyncing = true
        _ = try? await SyncEngine.shared.sync()
        isSyncing = false
        refreshStatus()
    }

    func resendEverything() async {
        SyncState.reset()
        refreshStatus()
        await syncNow()
    }

    func refreshStatus() {
        lastSuccess = SyncState.lastSuccess
        lastBackgroundSuccess = SyncState.lastBackgroundSuccess
        lastMessage = SyncState.lastMessage
        lastError = SyncState.lastError
    }
}

struct ContentView: View {
    @State private var model = AppModel()
    @State private var confirmResend = false
    @State private var showKey = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        NavigationStack {
            Form {
                if !HealthReader.isAvailable {
                    Section {
                        Text("Apple Health isn't available on this device. Run the app on an iPhone.")
                            .foregroundStyle(.red)
                    }
                }

                Section {
                    TextField("https://your-app.vercel.app", text: $model.serverAddress)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    HStack {
                        // The eye button switches between dots and the real text, to check for typos.
                        Group {
                            if showKey {
                                TextField("Upload key (INGEST_TOKEN)", text: $model.uploadKey)
                                    .font(.body.monospaced()) // makes spaces and odd dashes easier to spot
                            } else {
                                SecureField("Upload key (INGEST_TOKEN)", text: $model.uploadKey)
                            }
                        }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        Button {
                            showKey.toggle()
                        } label: {
                            Image(systemName: showKey ? "eye.slash" : "eye")
                                .foregroundStyle(.secondary)
                        }
                        .buttonStyle(.borderless) // only the icon is tappable, not the whole row
                        .accessibilityLabel(showKey ? "Hide upload key" : "Show upload key")
                    }
                    Button("Save and test connection") { Task { await model.saveAndTest() } }
                        .disabled(model.serverAddress.isEmpty || model.uploadKey.isEmpty)
                    if let message = model.connectionMessage {
                        Label(message, systemImage: model.connectionOK ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                            .foregroundStyle(model.connectionOK ? .green : .orange)
                            .font(.footnote)
                    }
                } header: {
                    Text("1. Server")
                } footer: {
                    Text("The upload key is stored in the iPhone's Keychain.")
                }

                Section {
                    if model.askedForHealthAccess {
                        // iOS never tells an app which read permissions were granted, only that it asked.
                        Label("Connected to Apple Health", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                        Text("To check or change categories: Settings → Health → Data Access & Devices → HealthBridge.")
                            .font(.footnote).foregroundStyle(.secondary)
                    } else {
                        Button("Allow access to Health data") { Task { await model.requestHealthAccess() } }
                            .disabled(!HealthReader.isAvailable)
                    }
                } header: {
                    Text("2. Apple Health")
                } footer: {
                    Text("Turn on all categories. iOS doesn't tell apps what you declined, so anything turned off just won't appear.")
                }

                Section("3. Sync") {
                    if model.isSyncing {
                        HStack { ProgressView(); Text("Syncing…") }
                    } else {
                        Button("Sync now") { Task { await model.syncNow() } }
                            .disabled(!(model.connectionOK || AppSettings().isConfigured) || !model.askedForHealthAccess)
                    }
                    if let last = model.lastSuccess {
                        LabeledContent("Last sync", value: last.formatted(.relative(presentation: .named)))
                    }
                    if model.askedForHealthAccess {
                        if let last = model.lastBackgroundSuccess {
                            LabeledContent("Last automatic sync", value: last.formatted(.relative(presentation: .named)))
                        } else {
                            Text("No automatic sync yet. iOS runs them on its own schedule, usually within an hour of new Health data.")
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    if let message = model.lastMessage {
                        Text(message).font(.footnote).foregroundStyle(.secondary)
                    }
                    if let error = model.lastError {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.footnote).foregroundStyle(.orange)
                    }
                }

                Section {
                    NavigationLink {
                        SleepSetupView()
                    } label: {
                        Label("Sleep tracking", systemImage: "bed.double")
                    }
                } header: {
                    Text("4. Sleep")
                } footer: {
                    Text("Logs bedtime and wake-up from your phone's charger dock and alarm, with no watch.")
                }

                Section {
                    Button("Re-send all history", role: .destructive) { confirmResend = true }
                        .disabled(model.isSyncing || !model.askedForHealthAccess)
                } footer: {
                    Text("Uploads the last \(SyncEngine.backfillDays) days and every workout again. Safe to do: the server overwrites instead of duplicating.")
                }
            }
            .navigationTitle("HealthBridge")
            .confirmationDialog("Re-send all history?", isPresented: $confirmResend, titleVisibility: .visible) {
                Button("Re-send") { Task { await model.resendEverything() } }
            }
            .refreshable { await model.syncNow() }
        }
        .onChange(of: scenePhase) { _, phase in
            // Sync whenever the app comes to the front.
            if phase == .active { Task { await model.syncNow() } }
        }
    }
}
