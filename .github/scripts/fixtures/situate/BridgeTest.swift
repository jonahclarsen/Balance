import AppKit
var harnessOpened: [String] = []
var quits = 0
@_cdecl("balance_replace_task_notifications") func fakeNotice(_ raw: UnsafePointer<CChar>) -> Int32 { 0 }
func log(_ s: String) { print(s); fflush(stdout) }
func check(_ name: String, _ ok: Bool) { log("\(ok ? "PASS" : "FAIL") \(name) [front=\(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "-")]") }
func wait(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s*1e9)) }
func update(site: Bool) {
  let t: [[String:Any]] = [["id":"app:b","kind":"app","value":"test.synthetic.blocked","category":""]] + (site ? [["id":"domain:x.test","kind":"domain","value":"x.test","category":"entertainment"]] : [])
  let d = try! JSONSerialization.data(withJSONObject:["modes":[["id":"dolo","name":"Dolo","active":true,"targets":t]]])
  String(data:d,encoding:.utf8)!.withCString { balanceSituateUpdate($0,false) }
}
func launch(_ n: String) async -> NSRunningApplication { let c=NSWorkspace.OpenConfiguration(); c.activates=true
  return try! await NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: CommandLine.arguments[1]+"/\(n).app"), configuration:c) }
@main struct H { static func main() {
  let a=NSApplication.shared; a.setActivationPolicy(.regular)
  Task { @MainActor in
    balanceSituateOnAppQuit { quits += 1 }
    update(site:true); await wait(1)
    let b = await launch("Browser"); await wait(2)
    check("browser starts in front", NSWorkspace.shared.frontmostApplication==b)
    NSApp.activate(ignoringOtherApps:true); await wait(1)
    check("link accepted", balanceSituateLink("balance://situate?mode=dolo&target=domain%3Ax.test&from=x.test"))
    NSApp.activate(ignoringOtherApps:true); await wait(1)
    update(site:true); await wait(1)
    check("browser stays back while blocked", NSWorkspace.shared.frontmostApplication != b)
    update(site:false); await wait(1.5)
    check("browser returns after pass", NSWorkspace.shared.frontmostApplication==b)
    b.terminate(); await wait(1.5)
    check("browser quit closes quiz", quits==1)
    let x = await launch("Blocked"); await wait(4)
    check("blocked app hidden and quiz asked", x.isHidden && harnessOpened.count>=1)
    let url = harnessOpened.last ?? ""
    check("its link accepted", balanceSituateLink(url))
    x.terminate(); await wait(1.5)
    check("blocked app quit closes quiz", quits==2)
    check("late link ignored", !balanceSituateLink(url))
    check("other links accepted", balanceSituateLink("balance://situate?mode=dolo&widget=1") && balanceSituateLink("balance://page/settings"))
    log("DONE")
    exit(0)
  }
  a.run() } }
