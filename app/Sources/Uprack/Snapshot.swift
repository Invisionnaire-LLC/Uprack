import AppKit
import SwiftUI

/// `Uprack --snapshot out.png`: draws the menu with live data into a PNG and quits.
/// Used to check the layout without clicking the menu-bar icon. `--phones` draws the Phones panel, `--adding <folder>` the
/// form that adds one.
@MainActor
enum Snapshot {
    /// True when it was asked for; the app then has no menu-bar icon.
    static func runIfAsked() -> Bool {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--snapshot"), i + 1 < args.count else { return false }
        let out = URL(fileURLWithPath: args[i + 1])
        let model = Model()
        Task { @MainActor in
            while model.ps == nil && model.error == nil { try? await Task.sleep(for: .milliseconds(100)) }
            if args.contains("--expanded") { model.expanded = Set(model.ps?.projects.map(\.path) ?? []) }
            else if args.contains("--collapsed") { model.expanded = [] }
            model.menuOpen = true
            if let i = args.firstIndex(of: "--adding") { model.adding = NewProject(folder: args[i + 1]); model.adding?.run = "npm run dev -- --port $PORT --strictPort" }
            if args.contains("--phones") { model.showPhones = true; try? await Task.sleep(for: .seconds(1)) }
            // Sized like the menu-bar window: to the view's own fitting size, nothing forced.
            let host = NSHostingView(rootView: MenuView(model: model))
            let window = NSWindow(contentRect: NSRect(x: 40, y: 40, width: 440, height: 100), styleMask: [.titled], backing: .buffered, defer: false)
            window.contentView = host
            window.orderFrontRegardless()
            try? await Task.sleep(for: .milliseconds(400))
            window.setContentSize(host.fittingSize)
            try? await Task.sleep(for: .milliseconds(600))
            let shot = Process()
            shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            shot.arguments = ["-x", "-o", "-l", String(window.windowNumber), out.path]
            try? shot.run()
            shot.waitUntilExit()
            exit(0)
        }
        return true
    }
}
