// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Uprack",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(name: "Uprack", path: "Sources/Uprack")
    ],
    swiftLanguageModes: [.v5]
)
