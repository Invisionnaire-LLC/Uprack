import SwiftUI

/// A folder picked with "Add project", not registered yet.
struct NewProject {
    var folder: String
    var name: String
    var run = ""

    init(folder: String) {
        self.folder = folder
        name = (folder as NSString).lastPathComponent.lowercased()
            .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
           .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    }
}

/// Shown in place of the list after a folder is picked: its name and how to start it.
struct AddView: View {
    @Bindable var model: Model

    var body: some View {
        if let folder = model.adding?.folder {
            VStack(alignment: .leading, spacing: 10) {
                Label((folder as NSString).abbreviatingWithTildeInPath, systemImage: "folder")
                    .font(.callout).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(folder)
                field("Name", text: \.name, placeholder: "my-site")
                Text("Its address will be \(model.adding?.name ?? "").\(model.ending)")
                    .font(.caption).foregroundStyle(.secondary)
                field("Start command", text: \.run, placeholder: "npm run dev -- --port $PORT").monospaced()
                Text("What you'd type in a terminal to start it. The server must use $PORT, the port Uprack gives it.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if let error = model.addError {
                    Text(error).font(.callout).foregroundStyle(.red).textSelection(.enabled)
                }
                HStack {
                    Spacer()
                    Button("Cancel") { model.adding = nil }.keyboardShortcut(.cancelAction)
                    Button("Add") { model.add(thenStart: false) }
                    Button("Add & Start") { model.add(thenStart: true) }
                        .keyboardShortcut(.defaultAction)
                        .disabled(model.adding?.run.trimmingCharacters(in: .whitespaces).isEmpty ?? true)
                }
                .disabled(model.adding?.name.isEmpty ?? true)
            }
            .padding(12)
        }
    }

    private func field(_ label: String, text: WritableKeyPath<NewProject, String>, placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.subheadline.weight(.semibold)).fontDesign(.default)
            TextField(placeholder, text: Binding(
                get: { model.adding?[keyPath: text] ?? "" },
                set: { model.adding?[keyPath: text] = $0 }
            ))
            .textFieldStyle(.roundedBorder)
            .accessibilityLabel(label)
        }
    }
}
