import AppKit
import Foundation

private var situateModes: [[String: Any]] = []
private var situateObservers: [NSObjectProtocol] = []
private var situatePrevious = Set<String>()
private var situatePreviousSoon: [String: Int] = [:]
/// False until the first update, whose "previous" state is unknown.
private var situateStarted = false
private var situatePrompt: SituatePrompt?
/// The app whose quiz was opened; it comes back to the front once a pass unblocks it.
private var situateReturn: (app: NSRunningApplication, until: Date)?
/// The app whose prompt was just answered. While the answer takes effect, macOS can bring
/// it forward again (focus returning as the prompt closes, or a quit's save dialog); that
/// is not a new attempt to open it, so it must not prompt again.
private var situateAnswered: (app: NSRunningApplication, until: Date, quitting: Bool)?
@_silgen_name("balance_replace_task_notifications") private func situateNotice(_ raw: UnsafePointer<CChar>) -> Int32

@_cdecl("balance_situate_update")
func balanceSituateUpdate(_ raw: UnsafePointer<CChar>, _ announce: Bool) {
    let data = Data(String(cString: raw).utf8)
    guard let status = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let modes = status["modes"] as? [[String: Any]] else { return }
    DispatchQueue.main.async {
        situateModes = modes
        let active = Set(modes.filter { $0["active"] as? Bool == true }.compactMap { $0["id"] as? String })
        func notify(_ mode: [String: Any], _ title: String) {
            let notice: [String: String] = ["situateNotice": "\(mode["name"] as? String ?? "Situate") \(title)", "situateBody": mode["description"] as? String ?? "", "mode": mode["id"] as? String ?? ""]
            if let data = try? JSONSerialization.data(withJSONObject: notice), let json = String(data: data, encoding: .utf8) { _ = json.withCString { situateNotice($0) } }
        }
        let soon = modes.reduce(into: [String: Int]()) { result, mode in
            if let id = mode["id"] as? String, let minutes = mode["soon"] as? Int { result[id] = minutes }
        }
        func clear(_ id: String) {
            if let data = try? JSONSerialization.data(withJSONObject: ["situateClear": id]), let json = String(data: data, encoding: .utf8) { _ = json.withCString { situateNotice($0) } }
        }
        for mode in modes {
            let id = mode["id"] as? String ?? ""
            let isOn = active.contains(id), wasOn = situatePrevious.contains(id)
            if announce && isOn && !wasOn { notify(mode, "is on") }
            else if announce, let minutes = soon[id], situatePreviousSoon[id] != minutes { notify(mode, "in \(minutes) min") }
            // A notice outlives its news once the mode changes again without a new one.
            else if situateStarted && (isOn != wasOn || soon[id] != situatePreviousSoon[id]) { clear(id) }
        }
        situatePrevious = active
        situatePreviousSoon = soon
        situateStarted = true
        if situateObservers.isEmpty {
            let center = NSWorkspace.shared.notificationCenter
            func observe(_ name: Notification.Name, _ handle: @escaping (NSRunningApplication) -> Void) {
                situateObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { note in
                    if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication { handle(app) }
                })
            }
            observe(NSWorkspace.didActivateApplicationNotification) { enforceSituate($0) }
            // A blocked app can finish launching or unhide itself after it was hidden.
            observe(NSWorkspace.didLaunchApplicationNotification) { hideSituate($0) }
            observe(NSWorkspace.didUnhideApplicationNotification) { hideSituate($0) }
        }
        // A hidden app can stay "frontmost" when nothing else took focus; it isn't in use.
        if let app = NSWorkspace.shared.frontmostApplication, !app.isHidden { enforceSituate(app) }
        resurfaceSituate()
    }
}
private func situateBlock(_ app: NSRunningApplication) -> (mode: [String: Any], target: [String: Any])? {
    guard let bundle = app.bundleIdentifier, bundle != "app.balance.local" else { return nil }
    for mode in situateModes {
        if let target = (mode["targets"] as? [[String: Any]])?.first(where: { $0["kind"] as? String == "app" && $0["value"] as? String == bundle }) { return (mode, target) }
    }
    return nil
}
/// Whether the app is settling after an answered prompt: nil if not, else whether it is quitting.
private func situateSettling(_ app: NSRunningApplication) -> Bool? {
    guard let answered = situateAnswered else { return nil }
    if Date() > answered.until || answered.app.isTerminated { situateAnswered = nil; return nil }
    return answered.app == app ? answered.quitting : nil
}
private func hideSituate(_ app: NSRunningApplication) {
    guard situateBlock(app) != nil else { return }
    // A quitting app may need to show its save dialog.
    if situateSettling(app) == true { return }
    app.hide()
    // A launching app ignores hide until it finishes and can show its first window later.
    for delay in [0.3, 1.0, 2.5] {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { if !app.isHidden && situateBlock(app) != nil { app.hide() } }
    }
}
private func resurfaceSituate() {
    guard let (app, until) = situateReturn else { return }
    if Date() > until || app.isTerminated { situateReturn = nil; return }
    guard situateBlock(app) == nil else { return }
    situateReturn = nil
    app.unhide()
    app.activate(options: [.activateAllWindows])
}
private func enforceSituate(_ app: NSRunningApplication) {
    guard let (mode, target) = situateBlock(app) else { return }
    hideSituate(app)
    if situateSettling(app) != nil { return }
    NSApp.activate(ignoringOtherApps: true)
    if let prompt = situatePrompt { prompt.alert.window.makeKeyAndOrderFront(nil); return }
    var url = URLComponents(string: "balance://situate")!
    url.queryItems = [URLQueryItem(name: "mode", value: mode["id"] as? String)]
    if target["category"] as? String == "entertainment" { url.queryItems?.append(URLQueryItem(name: "target", value: target["id"] as? String)) }
    let prompt = SituatePrompt(app: app, quiz: url.url)
    prompt.alert.messageText = "\(mode["name"] as? String ?? "Situate") is on"
    prompt.alert.informativeText = "Take a moment before opening this app. Your work is still there."
    situatePrompt = prompt
    prompt.show()
}
/// A non-modal alert. `runModal` would stall the main run loop, which also
/// delivers Siri captures and other distributed notifications.
private final class SituatePrompt: NSObject {
    let alert = NSAlert()
    private let app: NSRunningApplication
    private let quiz: URL?
    init(app: NSRunningApplication, quiz: URL?) {
        self.app = app
        self.quiz = quiz
        super.init()
    }
    func show() {
        let keep = alert.addButton(withTitle: "Keep the boundary")
        let open = alert.addButton(withTitle: "Open quiz")
        keep.target = self; keep.action = #selector(keepBoundary)
        open.target = self; open.action = #selector(openQuiz)
        alert.layout()
        alert.window.hidesOnDeactivate = false
        alert.window.level = .floating
        alert.window.center()
        alert.window.makeKeyAndOrderFront(nil)
    }
    @objc private func keepBoundary() {
        finish()
        situateAnswered = (app, Date().addingTimeInterval(60), true)
        // A normal quit, so the app can still ask to save unsaved work.
        app.terminate()
    }
    @objc private func openQuiz() {
        finish()
        situateAnswered = (app, Date().addingTimeInterval(5), false)
        situateReturn = (app, Date().addingTimeInterval(15 * 60))
        if let quiz { NSWorkspace.shared.open(quiz) }
    }
    private func finish() {
        alert.window.orderOut(nil)
        if situatePrompt === self { situatePrompt = nil }
        // The app may have come forward behind the prompt; it stays hidden until a pass unblocks it.
        hideSituate(app)
    }
}

/// The installed app's name for a bundle ID, or nil when it isn't installed.
@_cdecl("balance_situate_app_name")
func balanceSituateAppName(_ raw: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: String(cString: raw)) else { return nil }
    let bundle = Bundle(url: url)
    let name = bundle?.localizedInfoDictionary?["CFBundleDisplayName"] as? String
        ?? bundle?.infoDictionary?["CFBundleDisplayName"] as? String
        ?? FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: "")
    return strdup(name)
}
@_cdecl("balance_situate_free")
func balanceSituateFree(_ pointer: UnsafeMutablePointer<CChar>?) { free(pointer) }
