import XCTest
@testable import Inf5

final class VectorsTests: XCTestCase {
    func hex(_ s: String) -> Data {
        var d = Data(); var i = s.startIndex
        while i < s.endIndex { let j = s.index(i, offsetBy: 2); d.append(UInt8(s[i..<j], radix: 16)!); i = j }
        return d
    }
    func load() throws -> [String: Any] {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("vectors/inf512-v1.json")
        return try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
    }

    func testHkdfHmac() throws {
        for k in try load()["hkdfSha512"] as! [[String: Any]] {
            let o = Inf5.hkdf(hex(k["master"] as! String), salt: hex(k["salt"] as! String), info: k["info"] as! String, length: k["length"] as! Int)
            XCTAssertEqual(o, hex(k["okm"] as! String))
        }
        let m = (try load()["hmacSha512"] as! [[String: Any]])[0]
        XCTAssertEqual(Inf5.hmac(hex(m["key"] as! String), hex(m["data"] as! String)), hex(m["mac"] as! String))
    }

    func testGcm() throws {
        for k in try load()["gcm"] as! [[String: Any]] {
            let m = hex(k["master"] as! String), info = k["info"] as! String, pt = hex(k["plaintext"] as! String)
            let env = try Inf5.sealGCM(master: m, info: info, plaintext: pt, salt: hex(k["salt"] as! String), nonce: hex(k["nonce"] as! String))
            XCTAssertEqual(env, hex(k["envelope"] as! String))
            XCTAssertEqual(try Inf5.openGCM(master: m, info: info, envelope: env), pt)
            var bad = env; bad[bad.count - 1] ^= 1
            XCTAssertThrowsError(try Inf5.openGCM(master: m, info: info, envelope: bad))
        }
    }

    func testXts() throws {
        let v = try load()
        let r = (v["xtsRaw"] as! [[String: Any]])[0]
        XCTAssertEqual(try Inf5Xts.crypt(key: hex(r["key"] as! String), tweak: hex(r["tweak"] as! String), data: hex(r["plaintext"] as! String), encrypt: true), hex(r["ciphertext"] as! String))
        for k in v["xtsEnvelope"] as! [[String: Any]] {
            let m = hex(k["master"] as! String), info = k["info"] as! String, pt = hex(k["plaintext"] as! String)
            let env = try Inf5Xts.seal(master: m, info: info, plaintext: pt, tweak: hex(k["tweak"] as! String), salt: hex(k["salt"] as! String))
            XCTAssertEqual(env, hex(k["envelope"] as! String))
            XCTAssertEqual(try Inf5Xts.open(master: m, info: info, envelope: env), pt)
        }
        let eq = hex((v["negative"] as! [String: Any])["xtsEqualHalvesKey"] as! String)
        XCTAssertThrowsError(try Inf5Xts.crypt(key: eq, tweak: Data(count: 16), data: Data(count: 32), encrypt: true))
    }
}
