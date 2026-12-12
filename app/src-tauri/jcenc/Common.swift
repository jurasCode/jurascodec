// Общие утилиты jcenc: разбор аргументов, ошибки, синхронный HTTP, JSON, хранение учётных данных.

import Foundation
import Security

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write(("jcenc: " + msg + "\n").data(using: .utf8)!)
    exit(1)
}

func parseArgs() -> [String: String] {
    var out: [String: String] = [:]
    var it = CommandLine.arguments.dropFirst().makeIterator()
    while let k = it.next() {
        if k.hasPrefix("--"), let v = it.next() {
            out[String(k.dropFirst(2))] = v
        }
    }
    return out
}

func opt(_ opts: [String: String], _ k: String) -> String {
    guard let v = opts[k] else { fail("нет параметра --\(k)") }
    return v
}

func httpSync(_ req: URLRequest, body: Data? = nil) -> (Int, Data, [AnyHashable: Any]) {
    let sem = DispatchSemaphore(value: 0)
    var code = 0, data = Data(), headers: [AnyHashable: Any] = [:]
    var r = req
    if let body { r.httpBody = body }
    URLSession.shared.dataTask(with: r) { d, resp, e in
        if let h = resp as? HTTPURLResponse { code = h.statusCode; headers = h.allHeaderFields }
        data = d ?? (e?.localizedDescription.data(using: .utf8) ?? Data())
        sem.signal()
    }.resume()
    sem.wait()
    return (code, data, headers)
}

func formBody(_ f: [String: String]) -> Data {
    var cs = CharacterSet.alphanumerics
    cs.insert(charactersIn: "-._~")
    return f.map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: cs) ?? "")" }.joined(separator: "&").data(using: .utf8)!
}

func jsonObj(_ d: Data) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] ?? [:]
}

func loadStore(_ path: String) -> [String: [String: String]] {
    guard let d = FileManager.default.contents(atPath: path),
          let o = try? JSONSerialization.jsonObject(with: d) as? [String: [String: String]]
    else { return [:] }
    return o
}

func saveStore(_ path: String, _ s: [String: [String: String]]) {
    let d = try! JSONSerialization.data(withJSONObject: s, options: .prettyPrinted)
    FileManager.default.createFile(atPath: path, contents: d, attributes: [.posixPermissions: 0o600])
}

func b64url(_ d: Data) -> String {
    d.base64EncodedString()
        .replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_")
        .replacingOccurrences(of: "=", with: "")
}

func randomToken(_ n: Int) -> String {
    var b = [UInt8](repeating: 0, count: n)
    _ = SecRandomCopyBytes(kSecRandomDefault, n, &b)
    return b64url(Data(b))
}

func escapeHTML(_ s: String) -> String {
    s.replacingOccurrences(of: "&", with: "&amp;")
        .replacingOccurrences(of: "<", with: "&lt;")
        .replacingOccurrences(of: ">", with: "&gt;")
        .replacingOccurrences(of: "\"", with: "&quot;")
        .replacingOccurrences(of: "'", with: "&#39;")
}
