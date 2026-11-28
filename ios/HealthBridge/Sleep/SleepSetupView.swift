import SwiftUI

// Sleep tracking's only screens: setup (permissions and automations) and the activity log.
// Sleep itself is read through Grok Bot and Apple Health.

struct SleepSetupView: View {
    @State private var healthStatus = SleepHealth.shared.statusText
    @State private var locationStatus = SleepLocation.shared.statusText
    @State private var motionStatus = SleepMotion.statusText
    @State private var notificationStatus = "Not set up"
    @State private var message: String?

    private var store: SleepStore { .shared }

    var body: some View {
        Form {
            Section {
                if let open = store.data.engine.open {
                    Label(open.dockedSince == nil ? "Night in progress (phone off the charger)" : "In bed since \(SleepTracker.shared.clock(open.bedtime))", systemImage: "bed.double.fill")
                } else if let last = store.data.finished.first {
                    Label("Last night: \(SleepTracker.shared.duration(last.timeInBed)) in bed", systemImage: "moon.zzz")
                } else {
                    Label("No nights yet. Set up the automations below.", systemImage: "moon.zzz").foregroundStyle(.secondary)
                }
                NavigationLink("Activity") { SleepActivityView() }
            }

            Section {
                permission("Apple Health", "Saves each night as In Bed", healthStatus) {
                    do {
                        try await SleepHealth.shared.requestAccess()
                        await SleepTracker.shared.commitReadyNights() // save nights that waited for this
                    } catch { message = error.localizedDescription }
                }
                permission("Location", "City for each night. Choose Always, and keep Precise off", locationStatus) {
                    SleepLocation.shared.requestAccess()
                }
                permission("Motion & Fitness", "Guesses nights with no record, for Grok Bot to confirm", motionStatus) {
                    await SleepMotion.requestAccess()
                }
                permission("Notifications", "One quiet note each morning when a night is logged", notificationStatus) {
                    await SleepNotifier.requestAccess()
                }
            } header: {
                Text("Permissions")
            } footer: {
                Text("To change one later: Settings › Health › Data Access & Devices, or Settings › Privacy & Security, or Settings › Notifications.")
            }

            Section {
                step(1, "Open Shortcuts › Automation and tap +.")
                step(2, "Charger › Is Connected › Run Immediately, with Notify When Run off. Add the HealthBridge action Log Bedtime.")
                step(3, "Charger › Is Disconnected › Run Immediately, Notify When Run off. Add Log Off Charger. This is your wake-up on mornings without an alarm.")
                step(4, "Alarm › Is Stopped › Run Immediately, Notify When Run off. Add Log Wake.")
                step(5, "Turn off any old Bed Start / Bed End or Sleep Log automations.")
            } header: {
                Text("Automations")
            } footer: {
                Text("Bedtime is when the phone goes on the charger (5 PM to 5 AM). Picking it up again in the first hour moves bedtime. Pickups under 20 minutes don't count. Up longer in the night splits it with an awake gap.")
            }
        }
        .navigationTitle("Sleep")
        .task { await refresh() }
        .onAppear { SleepLocation.shared.onChange = { Task { await refresh() } } }
        .alert("HealthBridge", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
            Button("OK") { message = nil }
        } message: { Text(message ?? "") }
    }

    private func refresh() async {
        healthStatus = await SleepHealth.shared.status()
        locationStatus = SleepLocation.shared.statusText
        motionStatus = SleepMotion.statusText
        notificationStatus = await SleepNotifier.statusText()
    }

    private func permission(_ title: String, _ detail: String, _ status: String, action: @escaping () async -> Void) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if status == "Not set up" || status == "Only while using" {
                Button(status == "Only while using" ? "Always" : "Allow") {
                    Task {
                        await action()
                        await refresh()
                    }
                }
                .buttonStyle(.borderedProminent)
            } else {
                Text(status).font(.subheadline).foregroundStyle(status.hasPrefix("Allowed") || status.hasPrefix("Always") ? .green : .secondary)
            }
        }
    }

    private func step(_ n: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("\(n)").font(.subheadline.weight(.semibold)).foregroundStyle(.tint)
            Text(text)
        }
    }
}

struct SleepActivityView: View {
    private var store: SleepStore { .shared }

    var body: some View {
        List {
            if store.data.activity.isEmpty {
                Text("Nothing yet. Each charger and alarm event shows up here, with what it did.").foregroundStyle(.secondary)
            }
            ForEach(store.data.activity.reversed()) { item in
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.message)
                    Text(item.at.formatted(date: .abbreviated, time: .shortened)).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("Activity")
        .refreshable { SleepStore.shared.load() }
    }
}
