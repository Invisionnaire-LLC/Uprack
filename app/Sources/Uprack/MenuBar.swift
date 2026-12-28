import AppKit
import Observation
import SwiftUI

/// The icon in the menu bar and the popover under it.
///
/// Not SwiftUI's MenuBarExtra: its window grows with the content but never shrinks, so after
/// closing a project the menu floated in the middle of a window that was too tall. A popover
/// stays attached to the icon and follows its content's size both ways.
@MainActor
final class MenuBar: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    let model = Model()
    let popover = NSPopover()
    private var item: NSStatusItem?
    private var closedAt = Date.distantPast
    /// Pip in one colour, so macOS can tint it for a light or dark menu bar.
    private let logo: NSImage? = {
        let image = Bundle.main.image(forResource: "MenuIcon")
            ?? NSImage(systemSymbolName: "server.rack", accessibilityDescription: nil)
        image?.isTemplate = true
        image?.accessibilityDescription = "Uprack"
        return image
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let host = NSHostingController(rootView: MenuView(model: model))
        host.sizingOptions = .preferredContentSize
        popover.contentViewController = host
        popover.behavior = .transient
        popover.animates = false
        popover.delegate = self

        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.target = self
        item.button?.action = #selector(toggle)
        item.button?.sendAction(on: .leftMouseDown)
        item.button?.imagePosition = .imageLeading
        self.item = item
        // Once the folder picker is really gone: a popover shown while it closes is closed with it.
        model.reopenMenu = { [weak self] in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                guard let self, !self.popover.isShown else { return }
                self.closedAt = .distantPast
                self.toggle()
            }
        }
        updateIcon()
    }

    @objc func toggle() {
        if popover.isShown { popover.performClose(nil); return }
        // The click on the icon that closes the popover also lands here: don't open it again.
        guard let button = item?.button, Date.now.timeIntervalSince(closedAt) > 0.2 else { return }
        NSApp.activate()
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        popover.contentViewController?.view.window?.makeKey()
    }

    func popoverWillShow(_ notification: Notification) { model.menuOpen = true }

    func popoverWillClose(_ notification: Notification) {
        closedAt = .now
        model.menuOpen = false
    }

    func applicationDidResignActive(_ notification: Notification) { popover.performClose(nil) }

    /// How many registered servers are up, a warning on a port conflict. Runs again on each change.
    private func updateIcon() {
        let (up, conflict) = withObservationTracking {
            (model.ps?.upCount ?? 0, (model.ps?.conflicts ?? 0) > 0)
        } onChange: { [weak self] in
            Task { @MainActor in self?.updateIcon() }
        }
        item?.button?.image = conflict
            ? NSImage(systemSymbolName: "exclamationmark.triangle.fill", accessibilityDescription: "Uprack, port conflict")
            : logo
        item?.button?.title = up > 0 ? "\(up)" : ""
    }
}
