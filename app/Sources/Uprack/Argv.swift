import Darwin
import Foundation

/// `Uprack --argv <pid>`: prints a process's exact arguments as a JSON array, for
/// `uprack remember` (ps only gives them joined by spaces, which loses quoting).
enum Argv {
    static func runIfAsked() {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--argv"), i + 1 < args.count, let pid = Int32(args[i + 1]) else { return }
        guard let argv = of(pid),
              let data = try? JSONSerialization.data(withJSONObject: argv) else { exit(1) }
        FileHandle.standardOutput.write(data)
        exit(0)
    }

    static func of(_ pid: Int32) -> [String]? {
        var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
        var size = 0
        guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 4 else { return nil }
        var buf = [UInt8](repeating: 0, count: size)
        guard sysctl(&mib, 3, &buf, &size, nil, 0) == 0 else { return nil }
        let argc = buf.withUnsafeBytes { $0.load(as: Int32.self) }
        var i = 4
        while i < size && buf[i] != 0 { i += 1 }   // executable path
        while i < size && buf[i] == 0 { i += 1 }   // padding
        var out: [String] = []
        while out.count < argc && i < size {
            let start = i
            while i < size && buf[i] != 0 { i += 1 }
            out.append(String(decoding: buf[start..<i], as: UTF8.self))
            i += 1
        }
        return out.count == argc ? out : nil
    }
}
