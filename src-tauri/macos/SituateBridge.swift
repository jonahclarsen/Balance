import AppKit
import Foundation

private var situateModes: [[String: Any]] = []
private var situateObservers: [NSObjectProtocol] = []
private var situatePrevious = Set<String>()
private var situatePreviousSoon: [String: Int] = [:]
/// False until the first update, whose "previous" state is unknown.
private var situateStarted = false
/// The app whose quiz was opened; it comes back to the front once a pass unblocks it.
/// For a site's quiz, the app is the browser and `site` is what the quiz unblocks.
private var situateReturn: (app: NSRunningApplication, until: Date, site: (mode: String, target: String)?)?
/// The app (or a site's browser) that asked for the latest quiz; quitting it closes the quiz.
private var situateAsked: NSRunningApplication?
/// The name in a blocked app's quiz link, or nil when a site asked.
private var situateAskedName: String?
/// The last app in front other than Balance. A blocked page's quiz link comes from it.
private var situateLastApp: NSRunningApplication?
private var situateAppQuit: (@convention(c) () -> Void)?
/// The app whose quiz was just opened. While Balance comes forward, macOS can bring the
/// app forward again (a launch finishing or focus settling); that is not a new attempt to
/// open it, so it must not reopen the quiz.
private var situateOpened: (app: NSRunningApplication, until: Date)?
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
            if let app = NSWorkspace.shared.frontmostApplication { rememberSituate(app) }
            observe(NSWorkspace.didActivateApplicationNotification) { rememberSituate($0); enforceSituate($0) }
            observe(NSWorkspace.didTerminateApplicationNotification) { app in
                guard app == situateAsked else { return }
                situateAppQuit?()
            }
            // A blocked app can finish launching or unhide itself after it was hidden.
            observe(NSWorkspace.didLaunchApplicationNotification) { hideSituate($0) }
            observe(NSWorkspace.didUnhideApplicationNotification) { hideSituate($0) }
        }
        // A hidden app can stay "frontmost" when nothing else took focus; it isn't in use.
        if let app = NSWorkspace.shared.frontmostApplication, !app.isHidden { enforceSituate(app) }
        resurfaceSituate()
    }
}
private func rememberSituate(_ app: NSRunningApplication) {
    if app.activationPolicy == .regular && app != NSRunningApplication.current && app.bundleIdentifier != "app.balance.local" { situateLastApp = app }
}
private func situateBlock(_ app: NSRunningApplication) -> (mode: [String: Any], target: [String: Any])? {
    guard let bundle = app.bundleIdentifier, bundle != "app.balance.local" else { return nil }
    for mode in situateModes {
        if let target = (mode["targets"] as? [[String: Any]])?.first(where: { $0["kind"] as? String == "app" && $0["value"] as? String == bundle }) { return (mode, target) }
    }
    return nil
}
/// Whether the app's quiz was opened moments ago.
private func situateSettling(_ app: NSRunningApplication) -> Bool {
    guard let opened = situateOpened else { return false }
    if Date() > opened.until || opened.app.isTerminated { situateOpened = nil; return false }
    return opened.app == app
}
private func hideSituate(_ app: NSRunningApplication) {
    guard situateBlock(app) != nil else { return }
    app.hide()
    // A launching app ignores hide until it finishes and can show its first window later.
    for delay in [0.3, 1.0, 2.5] {
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { if !app.isHidden && situateBlock(app) != nil { app.hide() } }
    }
}
private func resurfaceSituate() {
    guard let (app, until, site) = situateReturn else { return }
    if Date() > until || app.isTerminated { situateReturn = nil; return }
    guard situateBlock(app) == nil else { return }
    if let site, situateBlocks(site) { return }
    situateReturn = nil
    app.unhide()
    app.activate(options: [.activateAllWindows])
}
private func situateBlocks(_ site: (mode: String, target: String)) -> Bool {
    guard let mode = situateModes.first(where: { $0["id"] as? String == site.mode }), mode["active"] as? Bool == true else { return false }
    return site.target.isEmpty || (mode["targets"] as? [[String: Any]])?.contains { $0["id"] as? String == site.target } == true
}
@_cdecl("balance_situate_on_app_quit")
func balanceSituateOnAppQuit(_ callback: @escaping @convention(c) () -> Void) {
    DispatchQueue.main.async { situateAppQuit = callback }
}
/// Notes the browser behind a blocked page's quiz link. Returns false for a link to ignore:
/// quitting a blocked app can bring it forward, and its quiz link then arrives after it is gone.
@_cdecl("balance_situate_link")
func balanceSituateLink(_ raw: UnsafePointer<CChar>) -> Bool {
    let link = String(cString: raw)
    return Thread.isMainThread ? acceptSituate(link) : DispatchQueue.main.sync { acceptSituate(link) }
}
private func acceptSituate(_ link: String) -> Bool {
    guard let url = URLComponents(string: link), url.host == "situate" else { return true }
    func value(_ name: String) -> String { url.queryItems?.first { $0.name == name }?.value ?? "" }
    let from = value("from")
    guard !from.isEmpty else { return true }
    // A blocked app's own quiz, already noted when it was opened.
    if let asked = situateAsked, situateAskedName == from { return !asked.isTerminated }
    guard let app = situateLastApp, !app.isTerminated, let bundle = app.bundleIdentifier,
          ["com.google.Chrome", "com.brave.Browser"].contains(where: { bundle == $0 || bundle.hasPrefix($0 + ".") }) else { return true }
    situateAsked = app
    situateAskedName = nil
    let site = (mode: value("mode"), target: value("target"))
    situateReturn = situateBlocks(site) ? (app, Date().addingTimeInterval(15 * 60), site) : nil
    return true
}
private func enforceSituate(_ app: NSRunningApplication) {
    guard let (mode, target) = situateBlock(app) else { return }
    hideSituate(app)
    if situateSettling(app) { return }
    var url = URLComponents(string: "balance://situate")!
    url.queryItems = [URLQueryItem(name: "mode", value: mode["id"] as? String)]
    if target["category"] as? String == "entertainment" { url.queryItems?.append(URLQueryItem(name: "target", value: target["id"] as? String)) }
    // Only the app's display name, so the quiz can say what was opened.
    if let name = app.localizedName { url.queryItems?.append(URLQueryItem(name: "from", value: name)) }
    situateOpened = (app, Date().addingTimeInterval(5))
    situateReturn = (app, Date().addingTimeInterval(15 * 60), nil)
    situateAsked = app
    situateAskedName = app.localizedName
    NSApp.activate(ignoringOtherApps: true)
    if let quiz = url.url { NSWorkspace.shared.open(quiz) }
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
