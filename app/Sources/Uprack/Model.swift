import AppKit
import Observation
import ServiceManagement

/// The menu's state: the last `uprack ps`, which rows are busy, and per-row errors.
@MainActor
@Observable
final class Model {
    var ps: PsResult?
    var error: String?
    var busy: Set<String> = []
    var rowError: [String: String] = [:]
    var menuOpen = false {
        didSet {
            if menuOpen && !oldValue { Task { await refresh() } }
            if !menuOpen { showPhones = false }
        }
    }
    /// The row whose start command is being edited, and the text in its field.
    var editingRun: String?
    var runText = ""
    /// The unregistered server being remembered, and the name typed for it.
    var remembering: Int?
    /// Project folders opened in the menu; the rest show as one line. Kept between launches.
    var expanded: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "expandedProjects") ?? []) {
        didSet { UserDefaults.standard.set(Array(expanded), forKey: "expandedProjects") }
    }

    func toggleExpanded(_ p: Project) {
        if expanded.contains(p.path) { expanded.remove(p.path) } else { expanded.insert(p.path) }
    }
    var rememberName = ""

    @ObservationIgnored private var refreshing = false
    /// A refresh was asked for while one ran (say right after Stop): run once more after it.
    @ObservationIgnored private var again = false
    @ObservationIgnored private var loop: Task<Void, Never>?

    init() {
        loop = Task { [weak self] in
            await self?.setUp()
            await self?.refresh()
            await self?.startWebPage()
            while !Task.isCancelled {
                guard let self else { return }
                await self.refresh()
                let seconds: Double = self.menuOpen ? 3 : 20
                try? await Task.sleep(for: .seconds(seconds))
            }
        }
    }

    /// The downloaded app sets itself up, and again after an update; one built from a clone was set up by hand.
    private func setUp() async {
        guard Runner.ownNode != nil else { return }
        let r = await Runner.run(["setup"])
        if r.status != 0 { setupError = Self.message(r, "Uprack could not set itself up") }
    }
    var setupError: String?

    private static func message(_ r: Runner.Result, _ fallback: String) -> String {
        r.err.replacingOccurrences(of: "uprack: ", with: "").trimmingCharacters(in: .whitespacesAndNewlines).ifEmpty(fallback)
    }

    // MARK: Add a project

    /// The folder being added; its form is open in place of the list.
    var adding: NewProject? { didSet { if adding == nil { addError = nil } } }
    var addError: String?
    /// What addresses end in, read off one of them.
    var ending: String {
        let url = ps?.projects.first?.servers.first?.url ?? ""
        return url.split(separator: ".", maxSplits: 1).dropFirst().first.map(String.init) ?? "localhost"
    }
    /// Opens the menu again: it closes when the folder picker comes up.
    @ObservationIgnored var reopenMenu: () -> Void = {}

    func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.message = "Choose your project's folder"
        panel.prompt = "Choose"
        NSApp.activate()
        guard panel.runModal() == .OK, let folder = panel.url?.path else { return }
        adding = NewProject(folder: folder)
        reopenMenu()
        Task {
            let guess = await Runner.run(["guess", "--path", folder]).out.trimmingCharacters(in: .whitespacesAndNewlines)
            if adding?.folder == folder && adding?.run.isEmpty == true { adding?.run = guess }
        }
    }

    func add(thenStart: Bool) {
        guard let new = adding else { return }
        let run = new.run.trimmingCharacters(in: .whitespacesAndNewlines)
        if ps?.projects.contains(where: { $0.servers.contains { $0.name == new.name } }) == true {
            addError = "“\(new.name)” is already in use. Pick another name."
            return
        }
        Task {
            let r = await Runner.run(["get", new.name, "--path", new.folder, "--run", run, "--json"])
            guard r.status == 0, let made = try? JSONDecoder().decode(Made.self, from: Data(r.out.utf8)) else {
                addError = Self.message(r, "Could not add it")
                return
            }
            adding = nil
            expanded.insert(made.path)
            await refresh()
            if thenStart { _ = await act(made.name, ["start", made.name]) }
        }
    }
    private struct Made: Decodable { var name: String; var path: String }

    /// The page listing every site (`uprack web`) comes back with the app after a restart.
    private func startWebPage() async {
        guard let page = ps?.projects.flatMap(\.servers).first(where: { $0.name == "uprack" }),
              !page.up, !page.conflict, !page.run.isEmpty else { return }
        _ = await act(page.name, ["start", page.name])
    }

    func refresh() async {
        if refreshing { again = true; return }
        refreshing = true
        defer { refreshing = false }
        repeat {
            again = false
            await load()
        } while again
    }

    private func load() async {
        let r = await Runner.run(["ps", "--json"])
        guard r.status == 0 else {
            error = r.err.trimmingCharacters(in: .whitespacesAndNewlines).ifEmpty("uprack ps failed")
            return
        }
        do {
            ps = try JSONDecoder().decode(PsResult.self, from: Data(r.out.utf8))
            error = nil
        } catch {
            self.error = "Could not read uprack ps: \(error.localizedDescription)"
        }
    }

    /// Runs one uprack command for a row, showing a spinner and any error under it.
    func act(_ key: String, _ args: [String]) async -> Bool {
        busy.insert(key)
        rowError[key] = nil
        let r = await Runner.run(args)
        busy.remove(key)
        if r.status != 0 {
            let lines = Self.message(r, "")
                .split(separator: "\n").prefix(6).joined(separator: "\n")
            rowError[key] = lines.ifEmpty("Failed (exit \(r.status))")
        }
        await refresh()
        return r.status == 0
    }

    func start(_ s: Server) { Task { _ = await act(s.name, ["start", s.name]) } }
    func stop(_ s: Server) { Task { _ = await act(s.name, ["stop", s.name]) } }
    func restart(_ s: Server) { Task { _ = await act(s.name, ["restart", s.name]) } }
    func start(_ c: Container) { container(c.name, "start", key: "c:" + c.name) }
    func stop(_ c: Container) { container(c.name, "stop", key: "c:" + c.name) }
    /// Starts or stops the container behind a registered Docker port; the spinner shows on the server's row.
    func toggleContainer(of s: Server) {
        guard let c = s.container else { return }
        container(c.name, c.running ? "stop" : "start", key: s.name)
    }
    private func container(_ name: String, _ action: String, key: String) {
        Task { _ = await act(key, ["container", action, name]) }
    }
    func stop(_ u: Unregistered) { Task { _ = await act("p:\(u.pid)", ["stop", "--pid", String(u.pid)]) } }

    func startAll(_ p: Project) {
        Task {
            for c in p.containers where !c.running { _ = await act("c:" + c.name, ["container", "start", c.name]) }
            for s in p.servers {
                if let c = s.container, !c.running { _ = await act(s.name, ["container", "start", c.name]) }
            }
            for s in p.servers where !s.up && !s.conflict && !s.run.isEmpty && s.container == nil {
                _ = await act(s.name, ["start", s.name])
            }
        }
    }

    func stopAll(_ p: Project) {
        Task {
            for s in p.servers where s.isProcess { _ = await act(s.name, ["stop", s.name]) }
            for s in p.servers {
                if let c = s.container, c.running { _ = await act(s.name, ["container", "stop", c.name]) }
            }
            for c in p.containers where c.running { _ = await act("c:" + c.name, ["container", "stop", c.name]) }
        }
    }

    func beginEditRun(_ s: Server, folder: String) {
        editingRun = s.name
        runText = s.run
        if s.run.isEmpty {
            Task {
                let r = await Runner.run(["guess", "--path", folder])
                if editingRun == s.name && runText.isEmpty {
                    runText = r.out.trimmingCharacters(in: .whitespacesAndNewlines)
                }
            }
        }
    }

    func saveRun(_ s: Server, thenStart: Bool) {
        let text = runText.trimmingCharacters(in: .whitespacesAndNewlines)
        editingRun = nil
        Task {
            guard await act(s.name, ["set", s.name, "--run", text]) else { return }
            if thenStart && !text.isEmpty { _ = await act(s.name, ["start", s.name]) }
        }
    }

    func beginRemember(_ u: Unregistered) {
        remembering = u.pid
        rememberName = (u.folder as NSString).lastPathComponent.lowercased()
    }

    func remember(_ u: Unregistered) {
        let name = rememberName.trimmingCharacters(in: .whitespacesAndNewlines)
        remembering = nil
        Task { _ = await act("p:\(u.pid)", ["remember", "--pid", String(u.pid), "--name", name]) }
    }

    func openLog(_ s: Server) {
        let path = "\(Runner.configDir)/logs/\(s.name).log"
        if FileManager.default.fileExists(atPath: path) {
            NSWorkspace.shared.open(URL(fileURLWithPath: path))
        } else {
            rowError[s.name] = "No log yet: uprack writes one when it starts this server."
        }
    }

    func open(_ url: String) {
        if let u = URL(string: url) { NSWorkspace.shared.open(u) }
    }

    // MARK: Phones

    /// The Phones panel is open, in place of the list.
    var showPhones = false {
        didSet { if !showPhones { pairCode = nil; justPaired = nil; phonesError = nil } }
    }
    var devices: [Device] = []
    var pairCode: PairCode?
    var justPaired: String?
    var phonesError: String?
    /// Whether phones can reach this Mac: `uprack phones --json`.
    var phonesReady: PhonesState?

    func turnOnPhones() {
        phonesError = nil
        Task {
            phonesReady = nil
            let r = await Runner.run(["phones", "on"])
            if r.status != 0 { phonesError = Self.message(r, "Could not turn it on") }
            await loadPhones()
            if phonesReady?.ready == true { newPairCode() }
        }
    }

    private func loadPhones() async { phonesReady = await phones(["phones", "--json"]) }

    /// Runs while the panel is open: with no phone yet it shows a code at once, then it notices the pairing.
    func watchPhones() async {
        await loadPhones()
        await loadDevices()
        if devices.isEmpty && phonesReady?.ready == true { newPairCode() }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(1.5))
            if Task.isCancelled { return }
            let before = Set(devices.map(\.id))
            await loadDevices()
            if pairCode != nil, let new = devices.first(where: { !before.contains($0.id) }) {
                pairCode = nil
                justPaired = new.name
            }
            if pairCode?.isOver == true {
                pairCode = nil
                phonesError = "The code ran out. Add the phone again for a new one."
            }
        }
    }

    func newPairCode() {
        justPaired = nil
        phonesError = nil
        Task { pairCode = await phones(["pair", "--json"]) }
    }

    func removeDevice(_ d: Device) {
        Task {
            let r = await Runner.run(["devices", "remove", d.id])
            if r.status != 0 { phonesError = r.err.trimmingCharacters(in: .whitespacesAndNewlines) }
            justPaired = nil
            await loadDevices()
        }
    }

    private func loadDevices() async {
        if let list: [Device] = await phones(["devices", "--json"]) { devices = list }
    }

    private func phones<T: Decodable>(_ args: [String]) async -> T? {
        let r = await Runner.run(args)
        if r.status == 0, let value = try? JSONDecoder().decode(T.self, from: Data(r.out.utf8)) { return value }
        phonesError = Self.message(r, "uprack \(args[0]) failed")
        return nil
    }

    // MARK: Open at login

    var opensAtLogin: Bool {
        get { SMAppService.mainApp.status == .enabled }
        set {
            do {
                if newValue { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
            } catch {
                self.error = "Open at login: \(error.localizedDescription)"
            }
        }
    }
}

extension String {
    func ifEmpty(_ other: String) -> String { isEmpty ? other : self }
}
