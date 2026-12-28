import SwiftUI

struct MenuView: View {
    @Bindable var model: Model
    /// Height of the rows, measured: the popover sizes itself to its content, and a
    /// scroll view on its own asks for almost none, so the list would collapse to nothing.
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            Divider()
            if model.adding != nil { AddView(model: model) } else if model.showPhones { PhonesView(model: model) } else { list }
            Divider()
            footer
        }
        .frame(width: 440)
    }

    private var list: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if let error = model.setupError ?? model.error {
                    Text(error).font(.callout).foregroundStyle(.red).textSelection(.enabled)
                }
                if let ps = model.ps {
                    ForEach(ps.projects) { ProjectSection(model: model, project: $0) }
                    if !ps.unregistered.isEmpty { unregistered(ps.unregistered) }
                    if ps.projects.allSatisfy({ $0.servers.allSatisfy { $0.name == "uprack" } }) && ps.unregistered.isEmpty {
                        VStack(spacing: 10) {
                            Text("No projects yet").font(.headline)
                            Text("Add one and it gets its own port and address, for good.").foregroundStyle(.secondary)
                            Button("Add project") { model.chooseFolder() }.controlSize(.large)
                        }
                        .frame(maxWidth: .infinity).padding(.vertical, 20)
                    }
                    if !ps.docker {
                        Text("Docker is not running, so containers aren't shown.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                } else if model.error == nil {
                    ProgressView().frame(maxWidth: .infinity)
                }
            }
            .padding(12)
            .background(GeometryReader { g in
                Color.clear.preference(key: ContentHeight.self, value: g.size.height)
            })
        }
        // 60 only until the rows are measured: a floor after that leaves a gap under a
        // short list (one collapsed project is about 44 high).
        .frame(height: min(contentHeight > 0 ? contentHeight : 60, 560))
        .onPreferenceChange(ContentHeight.self) { contentHeight = $0 }
    }

    private var header: some View {
        HStack {
            // The file itself: with dark icons on, macOS blackens the app icon.
            Image(nsImage: Bundle.main.image(forResource: "AppIcon") ?? NSApp.applicationIconImage).resizable().frame(width: 24, height: 24)
                .accessibilityHidden(true)
            Text(model.adding != nil ? "Add project" : model.showPhones ? "Phones" : "Uprack").font(.headline)
            Spacer()
            if model.adding == nil && !model.showPhones {
                Button { model.chooseFolder() } label: { Label("Add project", systemImage: "plus") }
                    .controlSize(.small)
            }
            Button {
                Task { await model.refresh() }
            } label: {
                Image(systemName: "arrow.clockwise")
            }
            .buttonStyle(.borderless)
            .help("Refresh")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private func unregistered(_ rows: [Unregistered]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Not registered").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
            ForEach(rows) { UnregisteredRow(model: model, row: $0) }
        }
    }

    private var footer: some View {
        HStack {
            Toggle("Open at login", isOn: $model.opensAtLogin).toggleStyle(.checkbox)
            Spacer()
            Button(model.showPhones ? "Done" : "Phones") { model.showPhones.toggle() }
                .help(model.showPhones ? "Back to your sites" : "Start and stop your sites from a phone")
            Button("Registry") {
                NSWorkspace.shared.open(URL(fileURLWithPath: Runner.configDir))
            }
            .help("Open ~/.config/uprack")
            Button("Quit") { NSApp.terminate(nil) }
        }
        .controlSize(.small)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }
}

private struct ContentHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

struct ProjectSection: View {
    let model: Model
    let project: Project

    private var startable: Int {
        project.servers.filter { s in
            if let c = s.container { return !c.running }
            return !s.up && !s.conflict && !s.run.isEmpty
        }.count + project.containers.filter { !$0.running }.count
    }

    private var stoppable: Int {
        project.servers.filter { $0.isProcess || ($0.container?.running ?? false) }.count
            + project.containers.filter(\.running).count
    }

    private var total: Int { project.servers.count + project.containers.count }

    private var upCount: Int {
        project.servers.filter(\.up).count + project.containers.filter(\.running).count
    }

    private var dotColor: Color {
        if project.servers.contains(where: \.conflict) { return .orange }
        return upCount > 0 ? .green : .secondary.opacity(0.4)
    }

    var body: some View {
        let open = model.expanded.contains(project.path)
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
                    .rotationEffect(.degrees(open ? 90 : 0))
                    .frame(width: 10)
                Dot(color: dotColor)
                (Text(project.title).font(.body.weight(.medium))
                    + Text(verbatim: "  (\(upCount)/\(total))").font(.caption.monospacedDigit()).foregroundStyle(.secondary))
                    .lineLimit(1)
                    .help("\(upCount) of \(total) up · \(project.path)")
                Spacer()
                if stoppable > 0 {
                    Button { model.stopAll(project) } label: { Image(systemName: "stop.fill") }
                        .buttonStyle(.borderless).help("Stop everything in \(project.title)")
                } else if startable > 0 {
                    Button { model.startAll(project) } label: { Image(systemName: "play.fill") }
                        .buttonStyle(.borderless).help("Start everything in \(project.title)")
                } else {
                    Image(systemName: "stop.fill").hidden()
                }
            }
            .contentShape(Rectangle())
            .onTapGesture { withAnimation(.easeOut(duration: 0.15)) { model.toggleExpanded(project) } }
            .help(project.path)
            if open {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(project.servers) { ServerRow(model: model, server: $0, folder: project.path) }
                    ForEach(project.containers) { ContainerRow(model: model, container: $0) }
                }
                .padding(.leading, 18)
                .padding(.bottom, 4)
            }
        }
    }
}

/// A coloured dot: up, down or in conflict.
struct Dot: View {
    let color: Color
    var body: some View { Circle().fill(color).frame(width: 8, height: 8) }
}

struct RowError: View {
    let text: String?
    var body: some View {
        if let text {
            Text(text).font(.caption).foregroundStyle(.red).textSelection(.enabled)
                .padding(.leading, 16)
        }
    }
}

struct ServerRow: View {
    @Bindable var model: Model
    let server: Server
    let folder: String

    private var dotColor: Color {
        server.conflict ? .orange : server.up ? .green : .secondary.opacity(0.4)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Dot(color: dotColor)
                VStack(alignment: .leading, spacing: 1) {
                    Text(server.name).lineLimit(1)
                    if server.isDocker {
                        Text(verbatim: "Docker · \(server.container?.name ?? "localhost:\(server.port)")")
                            .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    } else {
                        Button(server.url.replacingOccurrences(of: "http://", with: "")) { model.open(server.url) }
                            .buttonStyle(.link).font(.caption)
                    }
                }
                .help(server.note.isEmpty ? server.run : server.note)
                Spacer()
                Text(verbatim: ":\(server.port)").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                actions
            }
            if server.conflict, let l = server.listener {
                Text("Port taken by pid \(l.pid) from \(l.dir)").font(.caption).foregroundStyle(.orange)
                    .padding(.leading, 16).lineLimit(2)
            }
            if model.editingRun == server.name { runEditor }
            RowError(text: model.rowError[server.name])
        }
    }

    @ViewBuilder private var actions: some View {
        HStack(spacing: 2) {
            if model.busy.contains(server.name) {
                ProgressView().controlSize(.small)
            } else if let c = server.container {
                icon(c.running ? "stop.fill" : "play.fill", c.running ? "Stop container \(c.name)" : "Start container \(c.name)") {
                    model.toggleContainer(of: server)
                }
            } else if server.isDocker {
                EmptyView()
            } else if server.isProcess {
                if !server.run.isEmpty { icon("arrow.clockwise", "Restart") { model.restart(server) } }
                icon("stop.fill", "Stop") { model.stop(server) }
            } else if !server.up && !server.conflict {
                if server.run.isEmpty {
                    Button("Set start command…") { model.beginEditRun(server, folder: folder) }
                        .buttonStyle(.link).controlSize(.small)
                } else {
                    icon("play.fill", "Start") { model.start(server) }
                }
            }
            if !server.isDocker {
                Menu {
                    Button("Open \(server.url)") { model.open(server.url) }
                    Button { model.open("http://localhost:\(server.port)") } label: { Text(verbatim: "Open localhost:\(server.port)") }
                    Button("Show log") { model.openLog(server) }
                    Button(server.run.isEmpty ? "Set start command…" : "Edit start command…") {
                        model.beginEditRun(server, folder: folder)
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
            }
        }
    }

    private var runEditor: some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField("Command, run in \((folder as NSString).lastPathComponent) with $PORT set", text: $model.runText)
                .textFieldStyle(.roundedBorder).font(.system(.caption, design: .monospaced))
                .onSubmit { model.saveRun(server, thenStart: false) }
            HStack {
                Spacer()
                Button("Cancel") { model.editingRun = nil }
                Button("Save") { model.saveRun(server, thenStart: false) }
                Button("Save & Start") { model.saveRun(server, thenStart: true) }
                    .disabled(model.runText.trimmingCharacters(in: .whitespaces).isEmpty || server.up)
                    .keyboardShortcut(.defaultAction)
            }
            .controlSize(.small)
        }
        .padding(.leading, 16)
    }

    private func icon(_ name: String, _ help: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Image(systemName: name) }
            .buttonStyle(.borderless).help(help)
    }
}

struct ContainerRow: View {
    let model: Model
    let container: Container

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Dot(color: container.running ? .green : .secondary.opacity(0.4))
                Image(systemName: "shippingbox").foregroundStyle(.secondary).font(.caption)
                Text(container.name).lineLimit(1).help(container.status)
                Spacer()
                Text(verbatim: container.ports.map { ":\($0)" }.joined(separator: " "))
                    .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                if model.busy.contains("c:" + container.name) {
                    ProgressView().controlSize(.small)
                } else {
                    Button { container.running ? model.stop(container) : model.start(container) } label: {
                        Image(systemName: container.running ? "stop.fill" : "play.fill")
                    }
                    .buttonStyle(.borderless)
                    .help(container.running ? "Stop container" : "Start container")
                }
            }
            RowError(text: model.rowError["c:" + container.name])
        }
    }
}

struct UnregisteredRow: View {
    @Bindable var model: Model
    let row: Unregistered

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Dot(color: .green)
                VStack(alignment: .leading, spacing: 1) {
                    Text((row.folder as NSString).lastPathComponent).lineLimit(1)
                    Text(row.command).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
                .help("\(row.dir)\n\(row.command)")
                Spacer()
                ForEach(row.ports, id: \.self) { port in
                    Button { model.open("http://localhost:\(port)") } label: { Text(verbatim: ":\(port)") }
                        .buttonStyle(.link).font(.caption.monospacedDigit())
                        .help(Text(verbatim: "Open localhost:\(port)"))
                }
                if model.busy.contains("p:\(row.pid)") {
                    ProgressView().controlSize(.small)
                } else {
                    Button { model.beginRemember(row) } label: { Image(systemName: "bookmark") }
                        .buttonStyle(.borderless).help("Remember this server in uprack")
                    Button { model.stop(row) } label: { Image(systemName: "stop.fill") }
                        .buttonStyle(.borderless).help("Stop")
                }
            }
            if model.remembering == row.pid {
                HStack {
                    TextField("Name (becomes its address)", text: $model.rememberName)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { model.remember(row) }
                    Button("Cancel") { model.remembering = nil }
                    Button("Remember") { model.remember(row) }.keyboardShortcut(.defaultAction)
                }
                .controlSize(.small)
                .padding(.leading, 16)
            }
            RowError(text: model.rowError["p:\(row.pid)"])
        }
    }
}
