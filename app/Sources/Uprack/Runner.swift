import Foundation

/// Runs the uprack CLI: the one inside the app when it was downloaded, else the clone's, through
/// ~/.local/bin. GUI apps don't get the shell's PATH, so node, docker and lsof are looked up in the
/// usual Homebrew and system folders.
enum Runner {
    struct Result {
        let status: Int32
        let out: String
        let err: String
    }

    static let home = FileManager.default.homeDirectoryForCurrentUser.path
    /// The node that comes with the downloaded app; nil in one built from a clone.
    static let ownNode: String? = {
        let path = Bundle.main.bundlePath + "/Contents/Helpers/node"
        return FileManager.default.isExecutableFile(atPath: path) ? path : nil
    }()
    static let uprack = ownNode == nil ? "\(home)/.local/bin/uprack" : Bundle.main.bundlePath + "/Contents/Resources/cli/uprack.js"
    static let configDir = "\(home)/.config/uprack"

    static var environment: [String: String] {
        var env = ProcessInfo.processInfo.environment
        let extra = ["/opt/homebrew/bin", "/usr/local/bin", "\(home)/.local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
        let current = (env["PATH"] ?? "").split(separator: ":").map(String.init)
        env["PATH"] = (extra + current.filter { !extra.contains($0) }).joined(separator: ":")
        return env
    }

    static func run(_ args: [String]) async -> Result {
        await Task.detached(priority: .userInitiated) { runBlocking(args) }.value
    }

    /// Blocks until uprack exits; only called off the main thread.
    private static func runBlocking(_ args: [String]) -> Result {
        guard FileManager.default.fileExists(atPath: uprack) else {
            return Result(status: 127, out: "", err: "uprack is not installed at \(uprack)")
        }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: ownNode ?? "/usr/bin/env")
        process.arguments = (ownNode == nil ? ["node"] : []) + [uprack] + args
        process.environment = environment
        process.currentDirectoryURL = URL(fileURLWithPath: home)
        let out = Pipe()
        let err = Pipe()
        process.standardOutput = out
        process.standardError = err
        process.standardInput = FileHandle.nullDevice
        do {
            try process.run()
        } catch {
            return Result(status: 127, out: "", err: "Could not run node: \(error.localizedDescription)")
        }
        // Read both pipes at once so neither fills up and blocks uprack.
        var errData = Data()
        let errDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            errData = err.fileHandleForReading.readDataToEndOfFile()
            errDone.signal()
        }
        let outData = out.fileHandleForReading.readDataToEndOfFile()
        errDone.wait()
        process.waitUntilExit()
        let status = process.terminationStatus
        let errText = String(decoding: errData, as: UTF8.self)
        if status == 127 && errText.contains("env: node") {
            return Result(status: status, out: "", err: "node was not found in /opt/homebrew/bin or /usr/local/bin")
        }
        return Result(status: status, out: String(decoding: outData, as: UTF8.self), err: errText)
    }
}
