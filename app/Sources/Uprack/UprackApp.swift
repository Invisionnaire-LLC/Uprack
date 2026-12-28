import AppKit

/// Plain AppKit start: a SwiftUI App must have a scene, and a placeholder one opens an empty
/// window at launch.
@main
@MainActor
enum UprackApp {
    private static let menuBar = MenuBar()

    static func main() {
        Argv.runIfAsked()
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.mainMenu = editMenu()
        if !Snapshot.runIfAsked() { app.delegate = menuBar }
        app.run()
    }

    /// Never seen (the app has no menu bar of its own), but ⌘C, ⌘V and the rest in the text
    /// fields work through it.
    private static func editMenu() -> NSMenu {
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let main = NSMenu()
        main.addItem(NSMenuItem())
        let holder = NSMenuItem()
        holder.submenu = edit
        main.addItem(holder)
        return main
    }
}
