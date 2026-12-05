// swift-tools-version:5.9
import PackageDescription
let package = Package(
    name: "Inf5",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "Inf5", targets: ["Inf5"])],
    targets: [
        .target(name: "Inf5"),
        .testTarget(name: "Inf5Tests", dependencies: ["Inf5"]),
    ]
)
