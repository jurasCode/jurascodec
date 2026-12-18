// Звук в jcenc: декодирование кусков (одиночное и пакетное с кэшем файлов), волна, пики, запись микрофона, распознавание речи.

import AVFoundation
import Accelerate
import Foundation
import Speech

/// Кэш открытых AVURLAsset и их аудиодорожек — при пакетном сведении сотен нарезок файл открывается один раз.
final class AudioAssetCache {
    private var entries: [String: (AVURLAsset, AVAssetTrack)?] = [:]

    func get(_ path: String) -> (AVURLAsset, AVAssetTrack)? {
        if let hit = entries[path] { return hit }
        let asset = AVURLAsset(url: URL(fileURLWithPath: path))
        let sem = DispatchSemaphore(value: 0)
        var track: AVAssetTrack?
        Task {
            track = try? await asset.loadTracks(withMediaType: .audio).first
            sem.signal()
        }
        sem.wait()
        let pair = track.map { (asset, $0) }
        entries[path] = pair
        return pair
    }
}

func readAudioTrack(_ asset: AVURLAsset, _ track: AVAssetTrack, from: Double, dur: Double, rate: Int, _ sink: (UnsafeBufferPointer<Float>) -> Void) {
    guard rate > 0, from.isFinite, dur.isFinite, let reader = try? AVAssetReader(asset: asset) else { return }
    var skip = 0
    var remaining = Int.max
    if dur > 0 {
        // При пересчёте 44,1 → 48 кГц AVAssetReader начинает каждое чтение с переходного процесса.
        // Декодируем с запасом на общей сетке частот, затем отрезаем запас в отсчётах, без сдвига стыка.
        let start = max(0, (floor(from * 10) - 1) / 10)
        guard let lead = Int(exactly: ((from - start) * Double(rate)).rounded()), lead >= 0,
              let frames = Int(exactly: (dur * Double(rate)).rounded(.up)) else { return }
        skip = lead
        remaining = frames
        reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600_000),
                                       duration: CMTime(seconds: from - start + dur + 0.05, preferredTimescale: 600_000))
    }
    func emit(_ samples: UnsafeBufferPointer<Float>) {
        let frames = samples.count / 2
        let first = min(skip, frames)
        skip -= first
        let count = min(remaining, frames - first)
        if count == 0 { return }
        sink(UnsafeBufferPointer(rebasing: samples[(first * 2)..<((first + count) * 2)]))
        remaining -= count
    }
    let out = AVAssetReaderTrackOutput(track: track, outputSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVSampleRateKey: rate,
        AVNumberOfChannelsKey: 2,
        AVLinearPCMBitDepthKey: 32,
        AVLinearPCMIsFloatKey: true,
        AVLinearPCMIsNonInterleaved: false,
        AVLinearPCMIsBigEndianKey: false,
    ])
    guard reader.canAdd(out) else { return }
    reader.add(out)
    guard reader.startReading() else { return }
    while remaining > 0, let smp = out.copyNextSampleBuffer() {
        guard let block = CMSampleBufferGetDataBuffer(smp) else { continue }
        var len = 0
        var ptr: UnsafeMutablePointer<CChar>?
        guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &len, dataPointerOut: &ptr) == noErr, let ptr else { continue }
        if CMBlockBufferIsRangeContiguous(block, atOffset: 0, length: len) {
            ptr.withMemoryRebound(to: Float.self, capacity: len / 4) { emit(UnsafeBufferPointer(start: $0, count: len / 4)) }
        } else {
            var tmp = [Float](repeating: 0, count: len / 4)
            tmp.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: len, destination: $0.baseAddress!) }
            tmp.withUnsafeBufferPointer { emit($0) }
        }
    }
}

func readAudio(_ path: String, from: Double, dur: Double, rate: Int, _ sink: (UnsafeBufferPointer<Float>) -> Void) {
    let cache = AudioAssetCache()
    guard let (asset, track) = cache.get(path) else { return }
    readAudioTrack(asset, track, from: from, dur: dur, rate: rate, sink)
}

func runAudioIn(_ src: String, _ opts: [String: String]) -> Never {
    let out = FileHandle.standardOutput
    readAudio(src, from: Double(opts["from"] ?? "0") ?? 0, dur: Double(opts["dur"] ?? "0") ?? 0, rate: Int(opts["rate"] ?? "48000") ?? 48000) { buf in
        out.write(Data(buffer: buf))
    }
    exit(0)
}

struct AudioSliceReq: Decodable {
    let path: String
    let from: Double
    let dur: Double
    let rate: Int
}

/// Пакетное декодирование звука (stdin: JSON-массив AudioSliceReq; stdout: для каждого [u32 byteLen][PCM float32 стерео]).
func runAudioBatch() -> Never {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    guard let items = try? JSONDecoder().decode([AudioSliceReq].self, from: input) else {
        fail("audio-batch: неверный JSON")
    }
    let cache = AudioAssetCache()
    let out = FileHandle.standardOutput
    for it in items {
        var pcm = Data()
        if let (asset, track) = cache.get(it.path) {
            readAudioTrack(asset, track, from: max(0, it.from), dur: max(0, it.dur), rate: max(8000, it.rate)) { buf in
                pcm.append(Data(buffer: buf))
            }
        }
        var len = UInt32(pcm.count).littleEndian
        out.write(Data(bytes: &len, count: 4))
        if !pcm.isEmpty { out.write(pcm) }
    }
    exit(0)
}

func runPeakIn(_ src: String, _ opts: [String: String]) -> Never {
    var peak: Float = 0
    readAudio(src, from: Double(opts["from"] ?? "0") ?? 0, dur: Double(opts["dur"] ?? "0") ?? 0, rate: 48000) { buf in
        var m: Float = 0
        vDSP_maxmgv(buf.baseAddress!, 1, &m, vDSP_Length(buf.count))
        peak = max(peak, m)
    }
    print("peak \(peak)")
    exit(0)
}

func runPeaksIn(_ src: String, _ opts: [String: String]) -> Never {
    // пики по 1/rate секунды из звука 8 кГц: точности хватает для волны и синхронизации, читается быстро
    let pr = max(1, Int(opts["rate"] ?? "200") ?? 200)
    let sr = 8000
    let per = max(1, sr / pr)
    var peaks: [Float] = []
    var cur: Float = 0
    var n = 0
    readAudio(src, from: 0, dur: 0, rate: sr) { buf in
        var i = 0
        while i + 1 < buf.count {
            cur = max(cur, abs(buf[i]), abs(buf[i + 1]))
            n += 1
            if n == per { peaks.append(cur); cur = 0; n = 0 }
            i += 2
        }
    }
    if n > 0 { peaks.append(cur) }
    peaks.withUnsafeBufferPointer { FileHandle.standardOutput.write(Data(buffer: $0)) }
    exit(0)
}

func runRecord(_ outPath: String) -> Never {
    var granted = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
    if !granted {
        let sem = DispatchSemaphore(value: 0)
        AVCaptureDevice.requestAccess(for: .audio) { ok in granted = ok; sem.signal() }
        sem.wait()
    }
    guard granted else { fail("нет доступа к микрофону (Системные настройки → Конфиденциальность → Микрофон → JurasCodec)") }
    let engine = AVAudioEngine()
    let input = engine.inputNode
    let fmt = input.outputFormat(forBus: 0)
    guard fmt.sampleRate > 0, fmt.channelCount > 0 else { fail("микрофон не найден") }
    let settings: [String: Any] = [
        AVFormatIDKey: kAudioFormatLinearPCM,
        AVSampleRateKey: fmt.sampleRate,
        AVNumberOfChannelsKey: min(2, fmt.channelCount),
        AVLinearPCMBitDepthKey: 24,
        AVLinearPCMIsFloatKey: false,
        AVLinearPCMIsBigEndianKey: false,
    ]
    let file: AVAudioFile
    do { file = try AVAudioFile(forWriting: URL(fileURLWithPath: outPath), settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false) }
    catch { fail("файл записи: \(error.localizedDescription)") }
    let lock = NSLock()
    var peak: Float = 0
    var frames: Int64 = 0
    input.installTap(onBus: 0, bufferSize: 2048, format: fmt) { buf, _ in
        try? file.write(from: buf)
        var p: Float = 0
        if let ch = buf.floatChannelData {
            for c in 0..<Int(buf.format.channelCount) {
                var m: Float = 0
                vDSP_maxmgv(ch[c], 1, &m, vDSP_Length(buf.frameLength))
                p = max(p, m)
            }
        }
        lock.lock(); peak = max(peak, p); frames += Int64(buf.frameLength); lock.unlock()
    }
    do { try engine.start() } catch { fail("микрофон: \(error.localizedDescription)") }
    print("start \(Int(fmt.sampleRate))"); fflush(stdout)
    let timer = DispatchSource.makeTimerSource(queue: .global())
    timer.schedule(deadline: .now(), repeating: .milliseconds(50))
    timer.setEventHandler {
        lock.lock(); let p = peak; peak = 0; lock.unlock()
        print("lvl \(String(format: "%.3f", p))"); fflush(stdout)
    }
    timer.resume()
    // стоп — когда программа закрывает stdin
    while FileHandle.standardInput.availableData.count > 0 {}
    timer.cancel()
    input.removeTap(onBus: 0)
    engine.stop()
    lock.lock(); let total = frames; lock.unlock()
    print("done \(Double(total) / fmt.sampleRate)"); fflush(stdout)
    exit(0)
}

func runTranscribe(_ src: String, _ opts: [String: String]) -> Never {
    let from = Double(opts["from"] ?? "0") ?? 0, dur = Double(opts["dur"] ?? "0") ?? 0
    let locale = Locale(identifier: opts["locale"] ?? "ru-RU")
    let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("jc-speech-\(getpid()).wav")
    var mono: [Float] = []
    readAudio(src, from: from, dur: dur, rate: 16000) { buf in
        var i = 0
        while i + 1 < buf.count { mono.append((buf[i] + buf[i + 1]) / 2); i += 2 }
    }
    guard !mono.isEmpty else { fail("в куске нет звука") }
    let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16000, channels: 1, interleaved: false)!
    let pcm = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(mono.count))!
    pcm.frameLength = AVAudioFrameCount(mono.count)
    mono.withUnsafeBufferPointer { pcm.floatChannelData![0].update(from: $0.baseAddress!, count: mono.count) }
    do {
        let file = try AVAudioFile(forWriting: tmp, settings: fmt.settings)
        try file.write(from: pcm)
    } catch { fail("временный файл звука: \(error.localizedDescription)") }
    defer { try? FileManager.default.removeItem(at: tmp) }
    if #available(macOS 26, *) {
        let sem = DispatchSemaphore(value: 0)
        var words: [[String: Any]] = []
        var text = ""
        var err: String?
        Task {
            do {
                guard let loc = await DictationTranscriber.supportedLocale(equivalentTo: locale) else {
                    throw NSError(domain: "jc", code: 1, userInfo: [NSLocalizedDescriptionKey: "язык \(locale.identifier) не поддерживается"])
                }
                let tr = DictationTranscriber(locale: loc, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [], attributeOptions: [.audioTimeRange])
                if await AssetInventory.status(forModules: [tr]) != .installed,
                   let req = try await AssetInventory.assetInstallationRequest(supporting: [tr]) {
                    try await req.downloadAndInstall()
                }
                let file = try AVAudioFile(forReading: tmp)
                let an = SpeechAnalyzer(modules: [tr])
                let collect = Task {
                    var w: [[String: Any]] = []
                    var t = ""
                    for try await r in tr.results {
                        t += String(r.text.characters)
                        for run in r.text.runs {
                            let s = String(r.text[run.range].characters).trimmingCharacters(in: .whitespaces)
                            guard !s.isEmpty, let tr = run.audioTimeRange else { continue }
                            w.append(["w": s, "t": tr.start.seconds, "d": tr.duration.seconds])
                        }
                    }
                    return (w, t)
                }
                if let end = try await an.analyzeSequence(from: file) { try await an.finalizeAndFinish(through: end) } else { await an.cancelAndFinishNow() }
                (words, text) = try await collect.value
            } catch { err = error.localizedDescription }
            sem.signal()
        }
        sem.wait()
        if let err { fail("распознавание: \(err)") }
        let json: [String: Any] = ["words": words, "text": text.trimmingCharacters(in: .whitespaces), "onDevice": true]
        FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: json))
        exit(0)
    }
    var auth = SFSpeechRecognizer.authorizationStatus()
    if auth == .notDetermined {
        SFSpeechRecognizer.requestAuthorization { s in auth = s; CFRunLoopStop(CFRunLoopGetMain()) }
        CFRunLoopRun()
    }
    guard auth == .authorized else { fail("нет разрешения на распознавание речи (Системные настройки → Конфиденциальность → Распознавание речи)") }
    guard let rec = SFSpeechRecognizer(locale: locale), rec.isAvailable else { fail("распознавание для \(locale.identifier) недоступно") }
    let req = SFSpeechURLRecognitionRequest(url: tmp)
    req.shouldReportPartialResults = false
    if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
    req.addsPunctuation = true
    var result: SFSpeechRecognitionResult?
    var errText: String?
    rec.recognitionTask(with: req) { r, e in
        if let e { errText = e.localizedDescription; CFRunLoopStop(CFRunLoopGetMain()); return }
        if let r, r.isFinal { result = r; CFRunLoopStop(CFRunLoopGetMain()) }
    }
    CFRunLoopRun()
    if let errText, result == nil { fail("распознавание: \(errText)") }
    let segs = result?.bestTranscription.segments ?? []
    let words: [[String: Any]] = segs.map { ["w": $0.substring, "t": $0.timestamp, "d": $0.duration] }
    let json: [String: Any] = ["words": words, "text": result?.bestTranscription.formattedString ?? "", "onDevice": rec.supportsOnDeviceRecognition]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: json))
    exit(0)
}
