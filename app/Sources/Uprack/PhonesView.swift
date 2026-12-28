import CoreImage.CIFilterBuiltins
import SwiftUI

/// What `uprack pair --json` prints.
struct PairCode: Decodable {
    var url: String
    var code: String
    /// Milliseconds since 1970.
    var expires: Double
    var isOver: Bool { Date.now.timeIntervalSince1970 * 1000 >= expires }
}

/// What `uprack phones --json` prints.
struct PhonesState: Decodable {
    var on: Bool
    /// On, but for another network than this one.
    var away: Bool
    var ready: Bool
}

/// One line of `uprack devices --json`.
struct Device: Decodable, Identifiable {
    var id: String
    var name: String
    var added: String
}

/// Shown in place of the list: a QR code that pairs a phone, and the phones already paired.
struct PhonesView: View {
    let model: Model

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let error = model.phonesError {
                Text(error).font(.callout).foregroundStyle(.red).textSelection(.enabled)
            }
            if let state = model.phonesReady, !state.ready { turnOn(state) }
            if let code = model.pairCode { qr(code) }
            if let name = model.justPaired {
                Label("\(name) is paired. It can now start and stop your sites.", systemImage: "checkmark.circle.fill")
                    .foregroundStyle(.green)
            }
            ForEach(model.devices) { d in
                HStack {
                    Image(systemName: "iphone").foregroundStyle(.secondary)
                    Text(d.name)
                    Text("paired \(d.added.prefix(10))").font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    Button("Remove") { model.removeDevice(d) }.controlSize(.small)
                }
            }
            if model.pairCode == nil && model.phonesReady?.ready == true {
                Button("Add a phone") { model.newPairCode() }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await model.watchPhones() }
    }

    private func turnOn(_ state: PhonesState) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(state.away ? "You're on another network" : "Open your sites on your phone").font(.headline)
            Text("Everyone on this network will be able to open your sites. Only phones you pair can start and stop them. On any other network, Uprack closes them again by itself.")
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Button(state.away ? "Use this network" : "Turn on") { model.turnOnPhones() }.keyboardShortcut(.defaultAction)
        }
    }

    private func qr(_ code: PairCode) -> some View {
        VStack(spacing: 10) {
            if let image = Self.image(code.url) {
                Image(nsImage: image).interpolation(.none).resizable()
                    .frame(width: 200, height: 200)
                    .padding(12)
                    .background(.white, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityLabel("QR code that pairs a phone")
            }
            Text("Scan this with your phone's camera").font(.headline)
            Text("Or tap “Start and stop from this device” on the Uprack page and enter")
                .font(.caption).foregroundStyle(.secondary)
            Text("\(code.code.prefix(4))-\(code.code.suffix(4))")
                .font(.system(.title3, design: .monospaced).weight(.semibold)).textSelection(.enabled)
            Text("Works once, for 5 minutes. The phone must be on your network.")
                .font(.caption).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
    }

    private static func image(_ text: String) -> NSImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        guard let out = filter.outputImage, let cg = CIContext().createCGImage(out, from: out.extent) else { return nil }
        return NSImage(cgImage: cg, size: out.extent.size)
    }
}
