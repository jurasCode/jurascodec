// Облачные и ИИ-функции jcenc: Apple Intelligence, YouTube/TikTok OAuth и загрузка, OpenAI, Google Gemini и TTS.

import AVFoundation
import AppKit
import CryptoKit
import Foundation
import FoundationModels
import ImagePlayground

// ---------------------------------------------------------------- Apple Intelligence (на устройстве)

func runGenImage(_ prompt: String, _ opts: [String: String]) -> Never {
    let outPath = opt(opts, "out")
    guard #available(macOS 15.4, *) else { fail("генерация картинок нужна macOS 15.4 или новее") }
    let sem = DispatchSemaphore(value: 0)
    var err: String?
    Task {
        do {
            let creator = try await ImageCreator()
            let want = opts["style"] ?? "illustration"
            let style: ImagePlaygroundStyle = want == "animation" ? .animation : want == "sketch" ? .sketch : .illustration
            let use = creator.availableStyles.contains(style) ? style : (creator.availableStyles.first ?? style)
            var made: CGImage?
            for try await img in creator.images(for: [.text(prompt)], style: use, limit: 1) { made = img.cgImage; break }
            guard let made else { throw NSError(domain: "jc", code: 1, userInfo: [NSLocalizedDescriptionKey: "картинка не получилась"]) }
            let rep = NSBitmapImageRep(cgImage: made)
            try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: outPath))
        } catch { err = error.localizedDescription }
        sem.signal()
    }
    sem.wait()
    if let err { fail("Image Playground: \(err) (нужен Apple Intelligence в Системных настройках)") }
    print("done"); exit(0)
}

func runGenText(_ about: String) -> Never {
    guard #available(macOS 26, *) else { fail("генерация текста нужна macOS 26 или новее") }
    let sem = DispatchSemaphore(value: 0)
    var out: String?
    var err: String?
    Task {
        do {
            guard case .available = SystemLanguageModel.default.availability else {
                throw NSError(domain: "jc", code: 1, userInfo: [NSLocalizedDescriptionKey: "языковая модель Apple недоступна (включите Apple Intelligence)"])
            }
            let session = LanguageModelSession(instructions: "Ты пишешь короткие рекламные баннеры для вертикальных видео на русском языке. Отвечай строго четырьмя строками без кавычек и пояснений: 1) заголовок до 5 слов, 2) подзаголовок до 10 слов, 3) призыв к действию до 3 слов, 4) текст диктора на 6–9 секунд, живо и разговорно.")
            let r = try await session.respond(to: "Реклама: \(about)")
            out = r.content
        } catch { err = error.localizedDescription }
        sem.signal()
    }
    sem.wait()
    if let err { fail(err) }
    let lines = (out ?? "").split(separator: "\n").map {
        $0.trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: #"^\d[\).:]\s*"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "\"«»*"))
    }.filter { !$0.isEmpty }
    let json: [String: String] = [
        "title": lines.first ?? about,
        "subtitle": lines.count > 1 ? lines[1] : "",
        "cta": lines.count > 2 ? lines[2] : "Подробнее",
        "voice": lines.count > 3 ? lines[3...].joined(separator: " ") : "",
    ]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: json))
    exit(0)
}

// ---------------------------------------------------------------- публикация (YouTube, TikTok)

private let YT_PORT: UInt16 = 53681
private let TT_PORT: UInt16 = 53682
private func redirectURI(_ provider: String) -> String {
    provider == "tiktok" ? "http://localhost:\(TT_PORT)/callback/" : "http://127.0.0.1:\(YT_PORT)"
}

private func waitRedirect(port: UInt16, timeout: Int = 300) -> [String: String] {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { fail("не удалось открыть сокет для входа") }
    var yes: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    var addr = sockaddr_in(sin_len: UInt8(MemoryLayout<sockaddr_in>.size), sin_family: sa_family_t(AF_INET), sin_port: port.bigEndian, sin_addr: in_addr(s_addr: inet_addr("127.0.0.1")), sin_zero: (0, 0, 0, 0, 0, 0, 0, 0))
    let ok = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
    guard ok == 0, listen(fd, 4) == 0 else { close(fd); fail("порт \(port) занят — закройте программу, которая его использует") }
    var tv = timeval(tv_sec: timeout, tv_usec: 0)
    setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    while true {
        let c = accept(fd, nil, nil)
        if c < 0 { close(fd); fail("вход не завершён за \(timeout / 60) мин") }
        var ctv = timeval(tv_sec: 10, tv_usec: 0)
        setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, &ctv, socklen_t(MemoryLayout<timeval>.size))
        var buf = [UInt8](repeating: 0, count: 8192)
        let n = read(c, &buf, buf.count)
        let reqLine = String(decoding: buf.prefix(max(0, n)), as: UTF8.self).split(separator: "\r\n").first ?? ""
        let path = reqLine.split(separator: " ").dropFirst().first.map(String.init) ?? ""
        var q: [String: String] = [:]
        if let comps = URLComponents(string: "http://x" + path) { for it in comps.queryItems ?? [] { q[it.name] = it.value ?? "" } }
        let errMsg = escapeHTML(q["error_description"] ?? q["error"] ?? "")
        let html = q["code"] != nil ? "<h2>Готово</h2><p>Вход выполнен. Вернитесь в JurasCodec — это окно можно закрыть.</p>" : "<h2>Вход не выполнен</h2><p>\(errMsg)</p>"
        let body = "<!doctype html><meta charset=utf-8><body style='font:16px -apple-system;padding:40px'>\(html)</body>"
        let resp = "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n" + body
        _ = resp.withCString { write(c, $0, strlen($0)) }
        close(c)
        if q["code"] != nil || q["error"] != nil { close(fd); return q }
    }
}

func runOAuth(_ provider: String, _ opts: [String: String]) -> Never {
    let store = opt(opts, "store"), cid = opt(opts, "client-id")
    let secret = ProcessInfo.processInfo.environment["JC_OAUTH_SECRET"] ?? opts["client-secret"] ?? ""
    let verifier = randomToken(48), state = randomToken(16)
    let digest = Data(SHA256.hash(data: verifier.data(using: .utf8)!))
    var authURL: URLComponents
    if provider == "tiktok" {
        authURL = URLComponents(string: "https://www.tiktok.com/v2/auth/authorize/")!
        authURL.queryItems = [
            .init(name: "client_key", value: cid), .init(name: "scope", value: "user.info.basic,video.upload"),
            .init(name: "response_type", value: "code"), .init(name: "redirect_uri", value: redirectURI(provider)),
            .init(name: "state", value: state), .init(name: "code_challenge", value: digest.map { String(format: "%02x", $0) }.joined()),
            .init(name: "code_challenge_method", value: "S256"),
        ]
    } else {
        authURL = URLComponents(string: "https://accounts.google.com/o/oauth2/v2/auth")!
        authURL.queryItems = [
            .init(name: "client_id", value: cid), .init(name: "redirect_uri", value: redirectURI(provider)),
            .init(name: "response_type", value: "code"),
            .init(name: "scope", value: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly"),
            .init(name: "code_challenge", value: b64url(digest)), .init(name: "code_challenge_method", value: "S256"),
            .init(name: "access_type", value: "offline"), .init(name: "prompt", value: "consent"), .init(name: "state", value: state),
        ]
    }
    NSWorkspace.shared.open(authURL.url!)
    print("opened"); fflush(stdout)
    let q = waitRedirect(port: provider == "tiktok" ? TT_PORT : YT_PORT)
    guard q["state"] == state, let code = q["code"] else { fail("вход отменён: \(q["error_description"] ?? q["error"] ?? "неверный ответ")") }
    var tok: URLRequest
    var form: [String: String]
    if provider == "tiktok" {
        tok = URLRequest(url: URL(string: "https://open.tiktokapis.com/v2/oauth/token/")!)
        form = ["client_key": cid, "client_secret": secret, "code": code, "grant_type": "authorization_code", "redirect_uri": redirectURI(provider), "code_verifier": verifier]
    } else {
        tok = URLRequest(url: URL(string: "https://oauth2.googleapis.com/token")!)
        form = ["client_id": cid, "client_secret": secret, "code": code, "grant_type": "authorization_code", "redirect_uri": redirectURI(provider), "code_verifier": verifier]
    }
    tok.httpMethod = "POST"
    tok.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    let (st, data, _) = httpSync(tok, body: formBody(form))
    let j = jsonObj(data)
    guard st == 200, let refresh = j["refresh_token"] as? String else { fail("токен не получен (\(st)): \(String(decoding: data, as: UTF8.self).prefix(300))") }
    var all = loadStore(store)
    all[provider] = ["client": cid, "secret": secret, "refresh": refresh]
    saveStore(store, all)
    var name = ""
    if provider == "youtube", let access = j["access_token"] as? String {
        var r = URLRequest(url: URL(string: "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true")!)
        r.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
        let (_, d, _) = httpSync(r)
        name = (((jsonObj(d)["items"] as? [[String: Any]])?.first?["snippet"] as? [String: Any])?["title"] as? String) ?? ""
    }
    if provider == "tiktok", let access = j["access_token"] as? String {
        var r = URLRequest(url: URL(string: "https://open.tiktokapis.com/v2/user/info/?fields=display_name")!)
        r.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
        let (_, d, _) = httpSync(r)
        name = ((jsonObj(d)["data"] as? [String: Any])?["user"] as? [String: Any])?["display_name"] as? String ?? ""
    }
    all[provider]?["name"] = name
    saveStore(store, all)
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: ["ok": true, "name": name]))
    exit(0)
}

private func accessToken(_ provider: String, _ store: String) -> String {
    var all = loadStore(store)
    guard let a = all[provider], let refresh = a["refresh"] else { fail("сначала войдите в аккаунт \(provider == "tiktok" ? "TikTok" : "YouTube")") }
    var r = URLRequest(url: URL(string: provider == "tiktok" ? "https://open.tiktokapis.com/v2/oauth/token/" : "https://oauth2.googleapis.com/token")!)
    r.httpMethod = "POST"
    r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
    let form = provider == "tiktok"
        ? ["client_key": a["client"] ?? "", "client_secret": a["secret"] ?? "", "grant_type": "refresh_token", "refresh_token": refresh]
        : ["client_id": a["client"] ?? "", "client_secret": a["secret"] ?? "", "grant_type": "refresh_token", "refresh_token": refresh]
    let (st, data, _) = httpSync(r, body: formBody(form))
    let j = jsonObj(data)
    guard st == 200, let access = j["access_token"] as? String else { fail("вход устарел — войдите в аккаунт заново (\(st))") }
    if let nr = j["refresh_token"] as? String { all[provider]?["refresh"] = nr; saveStore(store, all) }
    return access
}

func runUpload(_ provider: String, _ opts: [String: String]) -> Never {
    let store = opt(opts, "store"), path = opt(opts, "file")
    guard let fh = FileHandle(forReadingAtPath: path), let size = (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? Int) ?? nil, size > 0 else {
        fail("файл ролика не найден")
    }
    let access = accessToken(provider, store)
    func chunk(_ off: Int, _ len: Int) -> Data { try! fh.seek(toOffset: UInt64(off)); return fh.readData(ofLength: len) }
    if provider == "youtube" {
        var meta: [String: Any] = [
            "snippet": [
                "title": String((opts["title"] ?? "Shorts").prefix(100)),
                "description": opts["desc"] ?? "",
                "categoryId": "22",
                "tags": (opts["tags"] ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty },
            ],
            "status": ["privacyStatus": opts["privacy"] ?? "unlisted", "selfDeclaredMadeForKids": false],
        ]
        if opts["paid"] == "1" { meta["paidProductPlacementDetails"] = ["hasPaidProductPlacement": true] }
        var r = URLRequest(url: URL(string: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status,paidProductPlacementDetails")!)
        r.httpMethod = "POST"
        r.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
        r.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        r.setValue(String(size), forHTTPHeaderField: "X-Upload-Content-Length")
        r.setValue("video/mp4", forHTTPHeaderField: "X-Upload-Content-Type")
        let (st, d, h) = httpSync(r, body: try! JSONSerialization.data(withJSONObject: meta))
        guard st == 200, let loc = (h["Location"] ?? h["location"]) as? String, let up = URL(string: loc) else {
            fail("YouTube отказал (\(st)): \(String(decoding: d, as: UTF8.self).prefix(400))")
        }
        let part = 8 * 1024 * 1024
        var off = 0
        var result: [String: Any] = [:]
        while off < size {
            let n = min(part, size - off)
            var p = URLRequest(url: up)
            p.httpMethod = "PUT"
            p.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
            p.setValue("bytes \(off)-\(off + n - 1)/\(size)", forHTTPHeaderField: "Content-Range")
            var tries = 0
            var (st2, d2, _) = httpSync(p, body: chunk(off, n))
            while (st2 >= 500 || st2 == 0) && tries < 4 { tries += 1; sleep(UInt32(2 * tries)); (st2, d2, _) = httpSync(p, body: chunk(off, n)) }
            if st2 == 308 { off += n }
            else if st2 == 200 || st2 == 201 { off = size; result = jsonObj(d2) }
            else { fail("загрузка прервана (\(st2)): \(String(decoding: d2, as: UTF8.self).prefix(300))") }
            print("progress \(String(format: "%.3f", Double(off) / Double(size)))"); fflush(stdout)
        }
        let id = result["id"] as? String ?? ""
        FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: ["id": id, "url": "https://youtube.com/shorts/\(id)"]))
        exit(0)
    } else {
        let maxChunk = 64 * 1024 * 1024
        let chunkSize = size <= maxChunk ? size : 10 * 1024 * 1024
        let count = size <= maxChunk ? 1 : size / chunkSize
        var r = URLRequest(url: URL(string: "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/")!)
        r.httpMethod = "POST"
        r.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
        r.setValue("application/json; charset=UTF-8", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = ["source_info": ["source": "FILE_UPLOAD", "video_size": size, "chunk_size": chunkSize, "total_chunk_count": count]]
        let (st, d, _) = httpSync(r, body: try! JSONSerialization.data(withJSONObject: body))
        let j = (jsonObj(d)["data"] as? [String: Any]) ?? [:]
        guard st == 200, let upload = j["upload_url"] as? String, let up = URL(string: upload) else {
            fail("TikTok отказал (\(st)): \(String(decoding: d, as: UTF8.self).prefix(400))")
        }
        for i in 0..<count {
            let off = i * chunkSize
            let n = i == count - 1 ? size - off : chunkSize
            var p = URLRequest(url: up)
            p.httpMethod = "PUT"
            p.setValue("video/mp4", forHTTPHeaderField: "Content-Type")
            p.setValue("bytes \(off)-\(off + n - 1)/\(size)", forHTTPHeaderField: "Content-Range")
            var tries = 0
            var (st2, d2, _) = httpSync(p, body: chunk(off, n))
            while (st2 >= 500 || st2 == 0) && tries < 4 { tries += 1; sleep(UInt32(2 * tries)); (st2, d2, _) = httpSync(p, body: chunk(off, n)) }
            guard st2 == 201 || st2 == 206 || st2 == 200 else { fail("загрузка в TikTok прервана (\(st2)): \(String(decoding: d2, as: UTF8.self).prefix(300))") }
            print("progress \(String(format: "%.3f", Double(off + n) / Double(size)))"); fflush(stdout)
        }
        FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: ["id": j["publish_id"] as? String ?? "", "url": ""]))
        exit(0)
    }
}

// ---------------------------------------------------------------- ChatGPT (OpenAI)

private func openAI(_ path: String, _ body: [String: Any]) -> Data {
    guard let key = ProcessInfo.processInfo.environment["OPENAI_API_KEY"], !key.isEmpty else {
        fail("нет ключа ChatGPT (OpenAI) — введите его в Студии")
    }
    var r = URLRequest(url: URL(string: "https://api.openai.com/v1/" + path)!)
    r.httpMethod = "POST"
    r.timeoutInterval = 180
    r.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    let (code, data, _) = httpSync(r, body: try! JSONSerialization.data(withJSONObject: body))
    if code != 200 {
        let msg = ((jsonObj(data)["error"] as? [String: Any])?["message"] as? String) ?? String(data: data, encoding: .utf8) ?? ""
        fail(code == 401 ? "ChatGPT: неверный ключ" : code == 429 ? "ChatGPT: лимит или нет денег на счёте OpenAI (\(msg))" : "ChatGPT \(code): \(msg)")
    }
    return data
}

func runOpenAIText(_ about: String, _ opts: [String: String]) -> Never {
    let sys = """
    Ты креативный копирайтер коротких рекламных вставок в вертикальных видео (Shorts, TikTok) на русском языке. \
    Верни JSON с полями: title — цепкий заголовок до 5 слов; subtitle — выгода до 9 слов; cta — призыв до 3 слов; \
    voice — текст для диктора на 6–9 секунд (15–25 слов), живо и разговорно, без хэштегов и эмодзи.
    """
    let d = openAI("chat/completions", [
        "model": opts["model"] ?? "gpt-4.1-mini",
        "response_format": ["type": "json_object"],
        "messages": [["role": "system", "content": sys], ["role": "user", "content": "Реклама: \(about)"]],
    ])
    let content = (((jsonObj(d)["choices"] as? [[String: Any]])?.first?["message"] as? [String: Any])?["content"] as? String) ?? "{}"
    let o = jsonObj(content.data(using: .utf8)!)
    let out: [String: String] = [
        "title": o["title"] as? String ?? about,
        "subtitle": o["subtitle"] as? String ?? "",
        "cta": o["cta"] as? String ?? "Подробнее",
        "voice": o["voice"] as? String ?? "",
    ]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: out))
    exit(0)
}

func runOpenAIImage(_ about: String, _ opts: [String: String]) -> Never {
    let outPath = opt(opts, "out")
    let prompt = "Яркая рекламная картинка для вертикального видео: \(about). Современный стиль, сочные цвета, один понятный главный объект по центру, чистый фон. Без текста, букв и логотипов."
    let d = openAI("images/generations", ["model": opts["model"] ?? "gpt-image-1", "prompt": prompt, "size": "1024x1536", "n": 1])
    guard let item = (jsonObj(d)["data"] as? [[String: Any]])?.first else { fail("ChatGPT не вернул картинку") }
    var png: Data?
    if let b64 = item["b64_json"] as? String { png = Data(base64Encoded: b64) }
    else if let u = item["url"] as? String, let url = URL(string: u) { png = httpSync(URLRequest(url: url)).1 }
    guard let png, (try? png.write(to: URL(fileURLWithPath: outPath))) != nil else { fail("картинку не удалось сохранить") }
    print("done"); exit(0)
}

// ---------------------------------------------------------------- Google Gemini (Interactions API)

private func gemini(_ body: [String: Any], timeout: TimeInterval = 300) -> [String: Any] {
    guard let key = ProcessInfo.processInfo.environment["GEMINI_API_KEY"], !key.isEmpty else {
        fail("нет ключа Gemini — введите его в Студии Shorts")
    }
    var r = URLRequest(url: URL(string: "https://generativelanguage.googleapis.com/v1beta/interactions")!)
    r.httpMethod = "POST"
    r.timeoutInterval = timeout
    r.setValue(key, forHTTPHeaderField: "x-goog-api-key")
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    r.setValue("2026-05-20", forHTTPHeaderField: "Api-Revision")
    let (code, data, _) = httpSync(r, body: try! JSONSerialization.data(withJSONObject: body))
    let obj = jsonObj(data)
    if code != 200 {
        let msg = ((obj["error"] as? [String: Any])?["message"] as? String) ?? String(data: data, encoding: .utf8) ?? ""
        fail(code == 401 || code == 403 ? "Gemini: неверный ключ или нет доступа (\(msg))"
             : code == 429 ? "Gemini: превышен лимит запросов (\(msg))"
             : "Gemini \(code): \(msg.prefix(300))")
    }
    if let status = obj["status"] as? String, status == "failed" || status == "cancelled" {
        let msg = ((obj["error"] as? [String: Any])?["message"] as? String) ?? status
        fail("Gemini: \(msg)")
    }
    return obj
}

private func geminiOutputs(_ obj: [String: Any]) -> [[String: Any]] {
    guard let steps = obj["steps"] as? [[String: Any]] else { return [] }
    var out: [[String: Any]] = []
    for st in steps where (st["type"] as? String) == "model_output" {
        if let items = st["content"] as? [[String: Any]] { out.append(contentsOf: items) }
    }
    return out
}

private func geminiMediaBytes(_ item: [String: Any], timeout: TimeInterval = 300) -> Data? {
    if let b64 = item["data"] as? String, let d = Data(base64Encoded: b64) { return d }
    if let u = item["uri"] as? String, let key = ProcessInfo.processInfo.environment["GEMINI_API_KEY"] {
        let dl = u.contains("alt=media") ? u : (u.contains("?") ? "\(u)&alt=media" : "\(u):download?alt=media")
        if let url = URL(string: dl) {
            var r = URLRequest(url: url)
            r.timeoutInterval = timeout
            r.setValue(key, forHTTPHeaderField: "x-goog-api-key")
            let (st, d, _) = httpSync(r)
            if st == 200 && !d.isEmpty { return d }
        }
        if let url = URL(string: u) {
            var r = URLRequest(url: url)
            r.timeoutInterval = timeout
            r.setValue(key, forHTTPHeaderField: "x-goog-api-key")
            let (st, d, _) = httpSync(r)
            if st == 200 && !d.isEmpty { return d }
        }
    }
    return nil
}

func runGeminiText(_ about: String, _ opts: [String: String]) -> Never {
    let sys = """
    Ты креативный копирайтер коротких рекламных вставок в вертикальных видео (Shorts, TikTok) на русском языке. \
    Верни JSON с полями: title — цепкий заголовок до 5 слов; subtitle — выгода до 9 слов; cta — призыв до 3 слов; \
    voice — текст для диктора на 6–9 секунд (15–25 слов), живо и разговорно, без хэштегов и эмодзи.
    """
    let schema: [String: Any] = [
        "type": "object",
        "properties": [
            "title": ["type": "string"],
            "subtitle": ["type": "string"],
            "cta": ["type": "string"],
            "voice": ["type": "string"],
        ],
        "required": ["title", "subtitle", "cta", "voice"],
    ]
    let resp = gemini([
        "model": opts["model"] ?? "gemini-4-hydrogen",
        "system_instruction": sys,
        "input": "Реклама: \(about)",
        "response_format": ["type": "text", "mime_type": "application/json", "schema": schema],
    ], timeout: 120)
    let text = geminiOutputs(resp).compactMap { ($0["type"] as? String) == "text" ? ($0["text"] as? String) : nil }.joined()
    let o = jsonObj((text.isEmpty ? "{}" : text).data(using: .utf8)!)
    let out: [String: String] = [
        "title": o["title"] as? String ?? about,
        "subtitle": o["subtitle"] as? String ?? "",
        "cta": o["cta"] as? String ?? "Подробнее",
        "voice": o["voice"] as? String ?? "",
    ]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: out))
    exit(0)
}

func runGeminiImage(_ about: String, _ opts: [String: String]) -> Never {
    let outPath = opt(opts, "out")
    let prompt = "Яркая рекламная картинка для вертикального видео 9:16: \(about). Современный стиль, сочные цвета, один понятный главный объект по центру, чистый выразительный фон. Без текста, букв и логотипов."
    let resp = gemini([
        "model": opts["model"] ?? "gemini-nano-banana-2.1",
        "input": prompt,
        "response_format": ["type": "image", "aspect_ratio": "9:16", "image_size": "2K"],
    ], timeout: 240)
    guard let item = geminiOutputs(resp).last(where: { ($0["type"] as? String) == "image" }),
          let raw = geminiMediaBytes(item, timeout: 120)
    else { fail("Gemini не вернул картинку") }
    let outURL = URL(fileURLWithPath: outPath)
    if let img = NSImage(data: raw), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil),
       let png = NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:]) {
        do { try png.write(to: outURL) } catch { fail("картинку не удалось сохранить: \(error.localizedDescription)") }
    } else {
        do { try raw.write(to: outURL) } catch { fail("картинку не удалось сохранить: \(error.localizedDescription)") }
    }
    print("done"); exit(0)
}

func runGeminiVideo(_ about: String, _ opts: [String: String]) -> Never {
    let outPath = opt(opts, "out")
    let durSec = max(3, min(15, Int((Double(opts["dur"] ?? "8") ?? 8).rounded())))
    let prompt = "Яркий динамичный вертикальный рекламный видеоролик в одном плавном непрерывном кадре: \(about). Современная кинематографичная съёмка, сочные цвета, плавное движение камеры, главный объект в центре. Без текста, букв и логотипов. Без речи и голосов, только лёгкий ненавязчивый фоновый звук."
    let resp = gemini([
        "model": opts["model"] ?? "gemini-omni-1.2-flash",
        "input": prompt,
        "response_format": ["type": "video", "aspect_ratio": "9:16", "duration": "\(durSec)s", "resolution": opts["res"] ?? "1080p"],
    ], timeout: 600)
    guard let item = geminiOutputs(resp).last(where: { ($0["type"] as? String) == "video" }),
          let raw = geminiMediaBytes(item, timeout: 300)
    else { fail("Gemini не вернул видео") }
    let outURL = URL(fileURLWithPath: outPath)
    try? FileManager.default.removeItem(at: outURL)
    do { try raw.write(to: outURL) } catch { fail("видео не удалось сохранить: \(error.localizedDescription)") }
    let asset = AVURLAsset(url: outURL)
    let sem = DispatchSemaphore(value: 0)
    var realDur = Double(durSec)
    Task {
        if let d = try? await asset.load(.duration), d.seconds.isFinite && d.seconds > 0 { realDur = d.seconds }
        sem.signal()
    }
    sem.wait()
    print("done \(realDur)")
    exit(0)
}

// ---------------------------------------------------------------- озвучка (Gemini / OpenAI / Mac)

func runTTS(_ text: String, _ opts: [String: String]) -> Never {
    let outURL = URL(fileURLWithPath: opt(opts, "out"))
    try? FileManager.default.removeItem(at: outURL)
    if opts["engine"] == "gemini" {
        let voice = opts["voice"] ?? "Kore"
        let resp = gemini([
            "model": opts["model"] ?? "gemini-3.8-flash-tts",
            "input": [[
                "type": "user_input",
                "content": [[
                    "type": "text",
                    "text": text,
                    "annotations": [[
                        "type": "speech_metadata",
                        "style": "Живо, уверенно и естественно на русском языке, как ведущий короткого рекламного ролика, без паузы в начале.",
                    ]],
                ]],
            ]],
            "response_format": ["type": "audio", "mime_type": "audio/wav"],
            "generation_config": ["speech_config": [["voice": voice]]],
        ], timeout: 180)
        guard let item = geminiOutputs(resp).last(where: { ($0["type"] as? String) == "audio" }),
              let raw = geminiMediaBytes(item, timeout: 120)
        else { fail("Gemini не вернул озвучку") }
        do { try raw.write(to: outURL) } catch { fail("озвучку не удалось сохранить: \(error.localizedDescription)") }
    } else if opts["engine"] == "openai" {
        let d = openAI("audio/speech", [
            "model": opts["model"] ?? "gpt-4o-mini-tts",
            "voice": opts["voice"] ?? "nova",
            "input": text,
            "instructions": "Говори по-русски живо и уверенно, как ведущий короткого рекламного ролика. Без пауз в начале.",
            "response_format": "wav",
        ])
        do { try d.write(to: outURL) } catch { fail("озвучку не удалось сохранить: \(error.localizedDescription)") }
    } else {
        let synth = AVSpeechSynthesizer()
        let u = AVSpeechUtterance(string: text)
        let ru = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("ru") }
        if let name = opts["voice"], let v = ru.first(where: { $0.name == name || $0.identifier == name }) { u.voice = v }
        else { u.voice = ru.max(by: { $0.quality.rawValue < $1.quality.rawValue }) ?? AVSpeechSynthesisVoice(language: "ru-RU") }
        u.rate = AVSpeechUtteranceDefaultSpeechRate * 1.05
        var file: AVAudioFile?
        var done = false
        var werr: String?
        synth.write(u) { buf in
            guard let pcm = buf as? AVAudioPCMBuffer else { return }
            if pcm.frameLength == 0 { done = true; return }
            do {
                if file == nil {
                    file = try AVAudioFile(forWriting: outURL, settings: pcm.format.settings, commonFormat: pcm.format.commonFormat, interleaved: pcm.format.isInterleaved)
                }
                try file!.write(from: pcm)
            } catch { werr = error.localizedDescription; done = true }
        }
        let until = Date().addingTimeInterval(60)
        while !done && Date() < until { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        file = nil
        if let werr { fail("озвучка: \(werr)") }
    }
    guard let f = try? AVAudioFile(forReading: outURL) else {
        fail("озвучка не получилась (нет русского голоса? Системные настройки → Универсальный доступ → Устная речь)")
    }
    print("done \(Double(f.length) / f.processingFormat.sampleRate)")
    exit(0)
}

func runVoices() -> Never {
    let ru = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("ru") }.sorted { $0.quality.rawValue > $1.quality.rawValue }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: ru.map { ["id": $0.identifier, "name": $0.name, "quality": $0.quality.rawValue] }))
    exit(0)
}
