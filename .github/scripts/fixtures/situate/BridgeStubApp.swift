import AppKit
@main struct Stub { static func main() {
 let a = NSApplication.shared; a.setActivationPolicy(.regular)
 let w = NSWindow(contentRect: NSRect(x:200,y:200,width:300,height:200), styleMask:[.titled], backing:.buffered, defer:false)
 w.title="Synthetic stub"; w.makeKeyAndOrderFront(nil); a.activate(ignoringOtherApps:true); a.run() } }
