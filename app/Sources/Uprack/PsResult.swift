import Foundation

/// What `uprack ps --json` prints.
struct PsResult: Decodable {
    var projects: [Project]
    var unregistered: [Unregistered]
    var docker: Bool
    var upCount: Int
    var conflicts: Int
}

struct Project: Decodable, Identifiable {
    var path: String
    var title: String
    var servers: [Server]
    var containers: [Container]
    var id: String { path }
}

struct Server: Decodable, Identifiable {
    var name: String
    var port: Int
    var url: String
    var note: String
    var run: String
    var up: Bool
    var conflict: Bool
    var listener: Listener?
    var startedByUprack: Bool
    /// The Docker container that publishes this port, when one does.
    var container: ServerContainer?
    var id: String { name }

    var isDocker: Bool { container != nil || listener?.kind == "docker" }
    var isProcess: Bool { up && listener?.kind == "process" }
}

struct ServerContainer: Decodable {
    var name: String
    var state: String
    var status: String
    var running: Bool { state == "running" }
}

struct Listener: Decodable {
    var pid: Int
    var command: String
    var dir: String
    var kind: String
}

struct Container: Decodable, Identifiable {
    var name: String
    var state: String
    var status: String
    var ports: [Int]
    var id: String { name }
    var running: Bool { state == "running" }
}

struct Unregistered: Decodable, Identifiable {
    var pid: Int
    var ports: [Int]
    var command: String
    var dir: String
    var folder: String
    var id: Int { pid }
}
