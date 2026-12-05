// jcenc — кодировщик jurasCodec (бета).
//
// Принимает кадры RGBA и звук PCM через stdin, кодирует видео аппаратным HEVC/H.264
// (VideoToolbox, Media Engine Apple Silicon) в режиме постоянного качества с потолком битрейта,
// ставит ключевые кадры на монтажных склейках и пишет MP4 через AVAssetWriter.
//
// Протокол stdin: заголовок 10 байт little-endian — тип u8, флаги u8, индекс u32, длина u32 — затем данные.
//   тип 1 — кадр RGBA (ширина×высота×4), флаг 1 — принудительный ключевой кадр, индекс — номер кадра
//   тип 5 — кусок прямого пути: JSON {path, start, frames, rate}, индекс — номер первого кадра
//   тип 6 — слой поверх видео для кусков прямого пути: RGBA (длина 0 — убрать слой)
//   тип 2 — звук PCM float32 с чередованием каналов (индекс — номер первого сэмпла)
//   тип 3 — конец
// stdout: строки «ready», «done <байт>»; ошибки — в stderr, код выхода ≠ 0.

import AVFoundation
import Accelerate
import Foundation
import VideoToolbox
import Vision
import Speech

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write(("jcenc: " + msg + "\n").data(using: .utf8)!)
    exit(1)
}

// ---------------------------------------------------------------- аргументы

var opts: [String: String] = [:]
var it = CommandLine.arguments.dropFirst().makeIterator()
while let k = it.next() { if k.hasPrefix("--"), let v = it.next() { opts[String(k.dropFirst(2))] = v } }
func opt(_ k: String) -> String { guard let v = opts[k] else { fail("нет параметра --\(k)") }; return v }

// ---------------------------------------------------------------- прокси
// jcenc --proxy-in <исходник> --out <прокси.mp4> [--proxy-size 540]: лёгкая копия для монтажа (H.264,
// аппаратное перекодирование системой), время и звук как у исходника. stdout: «progress 0.42», затем «done <байт>».
if let src = opts["proxy-in"] {
    let dst = URL(fileURLWithPath: opt("out"))
    let tmp = dst.deletingLastPathComponent().appendingPathComponent(".tmp-" + dst.lastPathComponent)
    try? FileManager.default.removeItem(at: tmp)
    let asset = AVURLAsset(url: URL(fileURLWithPath: src))
    let preset = (opts["proxy-size"] ?? "540") == "720" ? AVAssetExportPreset1280x720 : AVAssetExportPreset960x540
    guard let ex = AVAssetExportSession(asset: asset, presetName: preset) else { fail("прокси: исходник не читается") }
    ex.outputURL = tmp
    ex.outputFileType = .mp4
    ex.shouldOptimizeForNetworkUse = true
    let sem = DispatchSemaphore(value: 0)
    ex.exportAsynchronously { sem.signal() }
    while sem.wait(timeout: .now() + 0.5) == .timedOut {
        print(String(format: "progress %.3f", ex.progress))
        fflush(stdout)
    }
    guard ex.status == .completed else {
        try? FileManager.default.removeItem(at: tmp)
        fail("прокси: \(ex.error?.localizedDescription ?? "ошибка перекодирования")")
    }
    try? FileManager.default.removeItem(at: dst)
    do { try FileManager.default.moveItem(at: tmp, to: dst) } catch { fail("прокси: \(error.localizedDescription)") }
    let size = (try? FileManager.default.attributesOfItem(atPath: dst.path)[.size] as? Int) ?? 0
    print("done \(size)")
    fflush(stdout)
    exit(0)
}

// ---------------------------------------------------------------- звук по частям
// jcenc --audio-in <файл> --from <с> --dur <с> --rate <Гц>: PCM float32 стерео с чередованием в stdout.
// jcenc --peaks-in <файл> --rate <точек/с>: пиковые уровни float32 (волна) в stdout — без загрузки файла в память.
func readAudio(_ path: String, from: Double, dur: Double, rate: Int, _ sink: (UnsafeBufferPointer<Float>) -> Void) {
    let asset = AVURLAsset(url: URL(fileURLWithPath: path))
    let sem = DispatchSemaphore(value: 0)
    var track: AVAssetTrack?
    Task {
        track = try? await asset.loadTracks(withMediaType: .audio).first
        sem.signal()
    }
    sem.wait()
    guard let track, let reader = try? AVAssetReader(asset: asset) else { return }
    if dur > 0 { reader.timeRange = CMTimeRange(start: CMTime(seconds: from, preferredTimescale: 600_000), duration: CMTime(seconds: dur, preferredTimescale: 600_000)) }
    let out = AVAssetReaderTrackOutput(track: track, outputSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: 2,
        AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false, AVLinearPCMIsBigEndianKey: false,
    ])
    guard reader.canAdd(out) else { return }
    reader.add(out)
    guard reader.startReading() else { return }
    while let smp = out.copyNextSampleBuffer() {
        guard let block = CMSampleBufferGetDataBuffer(smp) else { continue }
        var len = 0
        var ptr: UnsafeMutablePointer<CChar>?
        guard CMBlockBufferGetDataPointer(block, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &len, dataPointerOut: &ptr) == noErr, let ptr else { continue }
        if CMBlockBufferIsRangeContiguous(block, atOffset: 0, length: len) {
            ptr.withMemoryRebound(to: Float.self, capacity: len / 4) { sink(UnsafeBufferPointer(start: $0, count: len / 4)) }
        } else {
            var tmp = [Float](repeating: 0, count: len / 4)
            tmp.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: len, destination: $0.baseAddress!) }
            tmp.withUnsafeBufferPointer { sink($0) }
        }
    }
}

if let src = opts["audio-in"] {
    let out = FileHandle.standardOutput
    readAudio(src, from: Double(opts["from"] ?? "0") ?? 0, dur: Double(opts["dur"] ?? "0") ?? 0, rate: Int(opts["rate"] ?? "48000") ?? 48000) { buf in
        out.write(Data(buffer: buf))
    }
    exit(0)
}

// jcenc --peak-in <файл> --from <с> --dur <с>: точный пик куска (48 кГц) — для нормализации
if let src = opts["peak-in"] {
    var peak: Float = 0
    readAudio(src, from: Double(opts["from"] ?? "0") ?? 0, dur: Double(opts["dur"] ?? "0") ?? 0, rate: 48000) { buf in
        var m: Float = 0
        vDSP_maxmgv(buf.baseAddress!, 1, &m, vDSP_Length(buf.count))
        peak = max(peak, m)
    }
    print("peak \(peak)")
    exit(0)
}

if let src = opts["peaks-in"] {
    // пики по 1/rate секунды из звука 8 кГц: точности хватает для волны и синхронизации, читается быстро
    let pr = Int(opts["rate"] ?? "200") ?? 200
    let sr = 8000
    let per = sr / pr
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

// ---------------------------------------------------------------- стабилизация
// jcenc --stab-in <файл> --from <с> --dur <с>: смещение каждого кадра относительно первого (Apple Vision).
// stdout: JSON {"w":…, "h":…, "t":[время], "x":[пиксели], "y":[пиксели]} — в пикселях кадра файла (без поворота).
if let src = opts["stab-in"] {
    let from = Double(opts["from"] ?? "0") ?? 0, dur = Double(opts["dur"] ?? "0") ?? 0
    let asset = AVURLAsset(url: URL(fileURLWithPath: src))
    let sem = DispatchSemaphore(value: 0)
    var track: AVAssetTrack?
    var size = CGSize.zero
    Task {
        track = try? await asset.loadTracks(withMediaType: .video).first
        size = (try? await track?.load(.naturalSize)) ?? .zero
        sem.signal()
    }
    sem.wait()
    guard let track, size.width > 0, let reader = try? AVAssetReader(asset: asset) else { fail("стабилизация: видео не читается") }
    if dur > 0 { reader.timeRange = CMTimeRange(start: CMTime(seconds: from, preferredTimescale: 600_000), duration: CMTime(seconds: dur, preferredTimescale: 600_000)) }
    // анализ на уменьшенном кадре (ширина 480): быстро и достаточно точно для дрожания камеры
    let aw = 480, ah = max(2, Int(Double(aw) * Double(size.height) / Double(size.width)) & ~1)
    let out = AVAssetReaderTrackOutput(track: track, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: aw, kCVPixelBufferHeightKey as String: ah,
    ])
    out.alwaysCopiesSampleData = false
    reader.add(out)
    guard reader.startReading() else { fail("стабилизация: \(reader.error?.localizedDescription ?? "")") }
    var ts: [Double] = [], xs: [Double] = [], ys: [Double] = []
    var prev: CVPixelBuffer?
    var cx = 0.0, cy = 0.0
    let k = Double(size.width) / Double(aw)
    while let smp = out.copyNextSampleBuffer() {
        guard let img = CMSampleBufferGetImageBuffer(smp) else { continue }
        if let p = prev {
            // сдвиг, совмещающий предыдущий кадр с текущим = движение картинки за кадр
            let req = VNTranslationalImageRegistrationRequest(targetedCVPixelBuffer: p)
            let h = VNImageRequestHandler(cvPixelBuffer: img)
            try? h.perform([req])
            if let o = req.results?.first as? VNImageTranslationAlignmentObservation {
                cx += Double(o.alignmentTransform.tx) * k
                cy -= Double(o.alignmentTransform.ty) * k // у Vision ось Y вверх
            }
        }
        prev = img
        ts.append(CMSampleBufferGetPresentationTimeStamp(smp).seconds)
        xs.append(cx); ys.append(cy)
    }
    let json: [String: Any] = ["w": Double(size.width), "h": Double(size.height), "t": ts, "x": xs, "y": ys]
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: json))
    exit(0)
}

// ---------------------------------------------------------------- распознавание речи (субтитры)
// jcenc --record <файл.wav>: запись с микрофона по умолчанию до закрытия stdin. stdout: «start <частота>»,
// затем «lvl <пик 0…1>» ~20 раз в секунду, в конце «done <секунд>».
if let outPath = opts["record"] {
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
    let settings: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: fmt.sampleRate, AVNumberOfChannelsKey: min(2, fmt.channelCount),
                                   AVLinearPCMBitDepthKey: 24, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false]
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
            for c in 0..<Int(buf.format.channelCount) { var m: Float = 0; vDSP_maxmgv(ch[c], 1, &m, vDSP_Length(buf.frameLength)); p = max(p, m) }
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

// jcenc --transcribe <файл> --from <с> --dur <с> --locale ru-RU: речь в текст на этом Mac (без интернета).
// stdout: JSON {"words":[{"w":"слово","t":начало,"d":длительность}...], "text":"…"}; время — от начала куска.
if let src = opts["transcribe"] {
    let from = Double(opts["from"] ?? "0") ?? 0, dur = Double(opts["dur"] ?? "0") ?? 0
    let locale = Locale(identifier: opts["locale"] ?? "ru-RU")
    // звук куска → временный WAV 16 кГц моно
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
    // macOS 26+: системный диктовочный распознаватель SpeechAnalyzer — на устройстве, без отдельного разрешения
    if #available(macOS 26, *) {
        let sem = DispatchSemaphore(value: 0)
        var words: [[String: Any]] = []
        var text = ""
        var err: String?
        Task {
            do {
                guard let loc = await DictationTranscriber.supportedLocale(equivalentTo: locale) else { throw NSError(domain: "jc", code: 1, userInfo: [NSLocalizedDescriptionKey: "язык \(locale.identifier) не поддерживается"]) }
                let tr = DictationTranscriber(locale: loc, contentHints: [], transcriptionOptions: [.punctuation], reportingOptions: [], attributeOptions: [.audioTimeRange])
                if await AssetInventory.status(forModules: [tr]) != .installed, let req = try await AssetInventory.assetInstallationRequest(supporting: [tr]) {
                    try await req.downloadAndInstall() // модель языка скачивается один раз системой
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
    // старые macOS: SFSpeechRecognizer (первый раз — системный запрос разрешения)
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

// jcenc --probe-in <файл>: «probe <ширина> <высота> <1 — без поворота>» — годится ли файл для прямого пути
if let src = opts["probe-in"] {
    let asset = AVURLAsset(url: URL(fileURLWithPath: src))
    let sem = DispatchSemaphore(value: 0)
    var line = "probe 0 0 0"
    Task {
        if let t = try? await asset.loadTracks(withMediaType: .video).first,
           let (size, tr, fmts) = try? await t.load(.naturalSize, .preferredTransform, .formatDescriptions) {
            // HDR (HLG/PQ): прямой путь переводит его в SDR BT.709 системным преобразованием яркости
            let hdr = fmts.contains { f in
                let tf = CMFormatDescriptionGetExtension(f, extensionKey: kCMFormatDescriptionExtension_TransferFunction) as? String
                return tf == (kCVImageBufferTransferFunction_ITU_R_2100_HLG as String) || tf == (kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ as String)
            }
            // размер кадра в файле, пригодность (не HDR) и поворот: a b c d tx ty
            line = "probe \(Int(size.width)) \(Int(size.height)) 1 \(tr.a) \(tr.b) \(tr.c) \(tr.d) \(tr.tx) \(tr.ty) \(hdr ? 1 : 0)"
        }
        sem.signal()
    }
    sem.wait()
    print(line)
    exit(0)
}

let outURL = URL(fileURLWithPath: opt("out"))
let width = Int(opt("width"))!, height = Int(opt("height"))!
let fpsNum = Int32(opt("fps-num"))!, fpsDen = Int64(opt("fps-den"))!
let codec = opts["codec"] ?? "hevc"
let quality = Float(opts["quality"] ?? "0.75")!
let maxBitrate = Int(opts["max-bitrate"] ?? "40000000")!
let fallbackBitrate = Int(opts["bitrate"] ?? "12000000")!
let audioRate = Int(opts["audio-rate"] ?? "48000")!
let channels = Int(opts["channels"] ?? "0")!
let fps = Double(fpsNum) / Double(fpsDen)

// ---------------------------------------------------------------- запись MP4

try? FileManager.default.removeItem(at: outURL)
let isProRes = codec.hasPrefix("prores")
// --hdr hlg|pq: HEVC Main10 BT.2020 — HDR-исходники без обработки идут в файл как есть (10 бит),
// всё остальное (SDR, титры, обработанные кадры) переводится в HDR системным преобразованием цвета
let hdrMode: String? = (codec == "hevc" && (opts["hdr"] == "hlg" || opts["hdr"] == "pq")) ? opts["hdr"] : nil
let hdrTF: CFString = hdrMode == "pq" ? kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ : kCVImageBufferTransferFunction_ITU_R_2100_HLG
// ProRes — монтажный формат для обмена с другими программами: MOV, звук PCM 24 бит без сжатия
guard let writer = try? AVAssetWriter(outputURL: outURL, fileType: isProRes ? .mov : .mp4) else { fail("не удалось создать файл") }
writer.shouldOptimizeForNetworkUse = true // moov в начале — быстрый старт в плеерах и браузерах
let writerQueue = DispatchQueue(label: "jcenc.writer")
var videoInput: AVAssetWriterInput?
var audioInput: AVAssetWriterInput?
var started = false
var pendingVideo: [CMSampleBuffer] = []
var writeError: String?

func waitReady(_ input: AVAssetWriterInput) {
    var spins = 0
    while !input.isReadyForMoreMediaData && writer.status == .writing && spins < 20000 { usleep(500); spins += 1 }
}

/// Создать дорожки по формату первого закодированного кадра и начать запись.
func startWriting(format: CMFormatDescription) {
    let v = AVAssetWriterInput(mediaType: .video, outputSettings: nil, sourceFormatHint: format)
    v.expectsMediaDataInRealTime = true
    guard writer.canAdd(v) else { fail("видео нельзя добавить в файл") }
    writer.add(v)
    videoInput = v
    if channels > 0 {
        let a = AVAssetWriterInput(mediaType: .audio, outputSettings: isProRes ? [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: audioRate,
            AVNumberOfChannelsKey: channels,
            AVLinearPCMBitDepthKey: 24,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ] : [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: audioRate,
            AVNumberOfChannelsKey: channels,
            AVEncoderBitRateKey: channels > 2 ? 384_000 : 256_000,
        ])
        a.expectsMediaDataInRealTime = true
        guard writer.canAdd(a) else { fail("звук нельзя добавить в файл") }
        writer.add(a)
        audioInput = a
    }
    guard writer.startWriting() else { fail("ошибка записи: \(writer.error?.localizedDescription ?? "")") }
    writer.startSession(atSourceTime: .zero)
    started = true
}

// ---------------------------------------------------------------- кодер VideoToolbox

var session: VTCompressionSession?
let codecType: CMVideoCodecType = codec == "h264" ? kCMVideoCodecType_H264
    : codec == "prores" ? kCMVideoCodecType_AppleProRes422
    : codec == "prores-hq" ? kCMVideoCodecType_AppleProRes422HQ
    : kCMVideoCodecType_HEVC
// ProRes аппаратно есть не на всех чипах (M1 Pro/Max и новее) — разрешаем и программный кодер
let spec: [CFString: Any] = isProRes ? [kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true] : [
    kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true,
    kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true,
]
let sourceAttrs: [CFString: Any] = [
    kCVPixelBufferPixelFormatTypeKey: hdrMode != nil ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
    kCVPixelBufferWidthKey: width,
    kCVPixelBufferHeightKey: height,
    kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any],
]
var st = VTCompressionSessionCreate(
    allocator: nil, width: Int32(width), height: Int32(height), codecType: codecType,
    encoderSpecification: spec as CFDictionary, imageBufferAttributes: sourceAttrs as CFDictionary,
    compressedDataAllocator: nil, outputCallback: nil, refcon: nil, compressionSessionOut: &session)
guard st == noErr, let vt = session else { fail("аппаратный кодер недоступен (\(st))") }

func set(_ key: CFString, _ value: Any) -> Bool { VTSessionSetProperty(vt, key: key, value: value as CFTypeRef) == noErr }
_ = set(kVTCompressionPropertyKey_RealTime, false)
if !isProRes {
    _ = set(kVTCompressionPropertyKey_ProfileLevel, codec == "h264" ? kVTProfileLevel_H264_High_AutoLevel : hdrMode != nil ? kVTProfileLevel_HEVC_Main10_AutoLevel : kVTProfileLevel_HEVC_Main_AutoLevel)
    _ = set(kVTCompressionPropertyKey_AllowFrameReordering, true) // B-кадры
}
_ = set(kVTCompressionPropertyKey_ExpectedFrameRate, fps)
// интервал опорных кадров: у jurasCodec — 5 с (замер: тот же PSNR при файле на 19 % меньше, чем при 2 с);
// склейки всё равно получают свой опорный кадр
_ = set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, Double(opts["gop"] ?? "2") ?? 2.0)
if hdrMode != nil {
    _ = set(kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_2020)
    _ = set(kVTCompressionPropertyKey_TransferFunction, hdrTF)
    _ = set(kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_2020)
    if hdrMode == "pq" { _ = set(kVTCompressionPropertyKey_HDRMetadataInsertionMode, kVTHDRMetadataInsertionMode_Auto) }
} else {
    _ = set(kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2)
    _ = set(kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)
    _ = set(kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2)
}
if #available(macOS 12.0, *) { _ = set(kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, opts["speed"] == "1") }
// постоянное качество (как CRF) с потолком битрейта; если режим недоступен — средний битрейт
let forceMode = opts["rate-mode"] ?? "quality"
var rateMode: String
if isProRes {
    rateMode = "prores" // у ProRes постоянное качество задаётся самим профилем
} else if forceMode == "quality", set(kVTCompressionPropertyKey_Quality, quality) {
    rateMode = "quality"
} else {
    _ = set(kVTCompressionPropertyKey_AverageBitRate, fallbackBitrate)
    rateMode = "bitrate"
}
// потолок битрейта — только в режиме среднего битрейта: в режиме качества ограничитель
// VideoToolbox ломает распределение (замер: качество 0,3 без потолка — 0,6 МБ, с потолком — 3,4 МБ)
if rateMode == "bitrate" { _ = set(kVTCompressionPropertyKey_DataRateLimits, [maxBitrate / 8, 1] as CFArray) }
VTCompressionSessionPrepareToEncodeFrames(vt)

func handleEncoded(_ status: OSStatus, _ sample: CMSampleBuffer?) {
    guard status == noErr, let sample else { writeError = "ошибка кодирования \(status)"; return }
    writerQueue.sync {
        if !started {
            guard let fmt = CMSampleBufferGetFormatDescription(sample) else { return }
            pendingVideo.append(sample)
            _ = fmt
            return
        }
        guard let v = videoInput else { return }
        waitReady(v)
        if !v.append(sample) { writeError = "не удалось записать кадр: \(writer.error?.localizedDescription ?? "")" }
    }
}

// ---------------------------------------------------------------- чтение stdin

let stdin = FileHandle.standardInput.fileDescriptor
func readExact(_ ptr: UnsafeMutableRawPointer, _ n: Int) -> Bool {
    var got = 0
    while got < n {
        let r = read(stdin, ptr + got, n - got)
        if r <= 0 { return false }
        got += r
    }
    return true
}

print("ready \(rateMode)")
fflush(stdout)

let frameBytes = width * height * 4
var rgba = [UInt8](repeating: 0, count: frameBytes)
var header = [UInt8](repeating: 0, count: 10)
// пул кадров BGRA на IOSurface: буферы переиспользуются, без выделения памяти на каждый кадр
let bgraPool: CVPixelBufferPool = {
    var pool: CVPixelBufferPool?
    let attrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any],
    ]
    CVPixelBufferPoolCreate(nil, [kCVPixelBufferPoolMinimumBufferCountKey: 8] as CFDictionary, attrs as CFDictionary, &pool)
    guard let pool else { fail("нет пула кадров BGRA") }
    return pool
}()
var frames = 0
let audioFormat: CMAudioFormatDescription? = {
    guard channels > 0 else { return nil }
    var asbd = AudioStreamBasicDescription(
        mSampleRate: Float64(audioRate), mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
        mBytesPerPacket: UInt32(4 * channels), mFramesPerPacket: 1, mBytesPerFrame: UInt32(4 * channels),
        mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 32, mReserved: 0)
    var desc: CMAudioFormatDescription?
    CMAudioFormatDescriptionCreate(allocator: nil, asbd: &asbd, layoutSize: 0, layout: nil, magicCookieSize: 0,
                                   magicCookie: nil, extensions: nil, formatDescriptionOut: &desc)
    return desc
}()
var pendingAudio: [CMSampleBuffer] = []

func appendAudio(_ data: UnsafeRawBufferPointer, firstSample: Int) {
    guard let fmt = audioFormat else { return }
    let count = data.count / (4 * channels)
    var block: CMBlockBuffer?
    CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: data.count, blockAllocator: nil,
                                       customBlockSource: nil, offsetToData: 0, dataLength: data.count, flags: 0, blockBufferOut: &block)
    guard let block else { return }
    CMBlockBufferReplaceDataBytes(with: data.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: data.count)
    var sample: CMSampleBuffer?
    CMAudioSampleBufferCreateReadyWithPacketDescriptions(
        allocator: nil, dataBuffer: block, formatDescription: fmt, sampleCount: count,
        presentationTimeStamp: CMTime(value: CMTimeValue(firstSample), timescale: CMTimeScale(audioRate)),
        packetDescriptions: nil, sampleBufferOut: &sample)
    guard let sample else { return }
    writerQueue.sync {
        guard started, let a = audioInput else { pendingAudio.append(sample); return }
        waitReady(a)
        _ = a.append(sample)
    }
}

/** Закодировать кадр с номером index (флаг 1 — ключевой). */
/// HDR-вывод: кадр не в цвете файла (SDR BGRA, 8-битный YUV) переводится в BT.2020 HLG/PQ 10 бит.
var hdrTransfer: VTPixelTransferSession?
func toHDR(_ pb: CVPixelBuffer) -> CVPixelBuffer {
    let tf = CVBufferCopyAttachment(pb, kCVImageBufferTransferFunctionKey, nil) as? String
    if CVPixelBufferGetPixelFormatType(pb) == kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange, tf == (hdrTF as String),
       CVPixelBufferGetWidth(pb) == width, CVPixelBufferGetHeight(pb) == height { return pb }
    if tf == nil {
        // кадр программы — SDR BT.709 (sRGB-подобная гамма)
        CVBufferSetAttachment(pb, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(pb, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(pb, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
    }
    if hdrTransfer == nil {
        VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &hdrTransfer)
        VTSessionSetProperty(hdrTransfer!, key: kVTPixelTransferPropertyKey_DestinationColorPrimaries, value: kCVImageBufferColorPrimaries_ITU_R_2020)
        VTSessionSetProperty(hdrTransfer!, key: kVTPixelTransferPropertyKey_DestinationTransferFunction, value: hdrTF)
        VTSessionSetProperty(hdrTransfer!, key: kVTPixelTransferPropertyKey_DestinationYCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_2020)
    }
    guard let pool = VTCompressionSessionGetPixelBufferPool(vt) else { fail("нет пула кадров") }
    var dst: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, pool, &dst)
    guard let dst, VTPixelTransferSessionTransferImage(hdrTransfer!, from: pb, to: dst) == noErr else { fail("перевод кадра в HDR") }
    CVBufferSetAttachment(dst, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_2020, .shouldPropagate)
    CVBufferSetAttachment(dst, kCVImageBufferTransferFunctionKey, hdrTF, .shouldPropagate)
    CVBufferSetAttachment(dst, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_2020, .shouldPropagate)
    return dst
}

func encode(_ pb0: CVPixelBuffer, index: Int, key: Bool) {
    let pb = hdrMode != nil ? toHDR(pb0) : pb0
    let pts = CMTime(value: CMTimeValue(Int64(index) * fpsDen), timescale: fpsNum)
    let dur = CMTime(value: CMTimeValue(fpsDen), timescale: fpsNum)
    let props: CFDictionary? = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let s = VTCompressionSessionEncodeFrame(vt, imageBuffer: pb, presentationTimeStamp: pts, duration: dur,
                                            frameProperties: props, infoFlagsOut: nil) { status, _, sample in
        handleEncoded(status, sample)
    }
    if s != noErr { fail("кадр \(index) не закодирован (\(s))") }
    frames += 1
    if !started {
        // формат дорожки известен только после первого закодированного кадра
        VTCompressionSessionCompleteFrames(vt, untilPresentationTimeStamp: .invalid)
        writerQueue.sync {
            guard let first = pendingVideo.first, let fmt = CMSampleBufferGetFormatDescription(first) else { return }
            startWriting(format: fmt)
            for smp in pendingVideo { waitReady(videoInput!); _ = videoInput!.append(smp) }
            pendingVideo.removeAll()
            if let a = audioInput { for smp in pendingAudio { waitReady(a); _ = a.append(smp) } }
            pendingAudio.removeAll()
        }
    }
    if let e = writeError { fail(e) }
}

// ---------------------------------------------------------------- прямой путь (умный рендер)
// Кусок таймлайна, где в кадре только одно видео без эффектов: исходник читается и кодируется здесь же,
// без сборки кадра в окне. Кадры декодируются аппаратно сразу в YUV 4:2:0 — без пересчёта цвета через RGB.

var transfer: VTPixelTransferSession?
func transferSession() -> VTPixelTransferSession {
    if transfer == nil { VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer) }
    return transfer!
}

/// Обработка кадра источника (та же математика, что в окне программы): цветовая матрица 3×4 (RGB, сдвиг в долях 0..1),
/// таблицы на канал, размытие (3 прохода box blur ≈ гаусс).
struct Op: Decodable { let k: String; let m: [Double]?; let r: [UInt8]?; let g: [UInt8]?; let b: [UInt8]?; let radius: Int?; let path: String? }

/// Кусок прямого пути. Необязательные поля по кадрам (массив длины 1 — одно значение на весь кусок):
/// alpha — непрозрачность над чёрным, xf — аффинное отображение пикселей исходника в кадр (a b c d tx ty),
/// crop — используемая часть исходника (x y w h, пиксели).
struct Segment: Decodable {
    let path: String; let start: Double; let frames: Int; let rate: Double?
    let ops: [Op]?; let alpha: [Double]?; let xf: [[Double]]?; let crop: [[Double]]?
    /// второй источник поверх (кроссфейд): те же поля, кадры читаются вторым читателем
    let b: [Segment]?
    /// HDR-исходник: читать с преобразованием в SDR BT.709 (кадр уже повёрнут, как его показывают)
    let tm: Bool?
    /// маска Pan/Crop по кадрам: [фигура 1 — прямоугольник, 2 — эллипс; инверсия 0/1; центр x, y; полуширина, полувысота
    /// (пиксели кадра события); сигма растушёвки (пиксели); обратная матрица движения a b c d e f]
    let mask: [[Double]]?
    /// переход по кадрам: [тип 1 — шторка, 2 — диафрагма; прогресс 0..1]
    let clip: [[Double]]?
    /// источник — фото (один кадр на весь кусок)
    let img: Bool?
    func at<T>(_ a: [T]?, _ j: Int) -> T? { guard let a, !a.isEmpty else { return nil }; return a[min(j, a.count - 1)] }
}

/// Открытое чтение исходника: следующий кусок того же файла, идущий подряд, продолжает его без перемотки.
/// Источник кадров куска: видео (чтение по порядку) или фото (один кадр на весь кусок).
protocol FrameProvider: AnyObject {
    var path: String { get }
    var lastTs: Double { get set }
    func frame(at ts: Double) -> CVPixelBuffer
    func close()
}

/// Фото с диска: ориентация EXIF применяется, как при показе; кадр BGRA создаётся один раз.
final class ImageSource: FrameProvider {
    let path: String
    var lastTs = -1.0
    let buffer: CVPixelBuffer
    init(path: String) {
        self.path = path
        guard let src = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let pw = props[kCGImagePropertyPixelWidth] as? Int, let ph = props[kCGImagePropertyPixelHeight] as? Int,
              let img = CGImageSourceCreateThumbnailAtIndex(src, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true,
                  kCGImageSourceCreateThumbnailWithTransform: true,
                  kCGImageSourceThumbnailMaxPixelSize: max(pw, ph),
              ] as CFDictionary)
        else { fail("фото не читается: \(path)") }
        let w = img.width, h = img.height
        var pb: CVPixelBuffer?
        CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary, &pb)
        guard let pb else { fail("нет буфера для фото") }
        CVPixelBufferLockBaseAddress(pb, [])
        // без premultiply: прозрачность фото учитывается дальше в обработке, как в окне программы
        let ctx = CGContext(data: CVPixelBufferGetBaseAddress(pb), width: w, height: h, bitsPerComponent: 8,
                            bytesPerRow: CVPixelBufferGetBytesPerRow(pb), space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        CVPixelBufferUnlockBaseAddress(pb, [])
        // CGContext хранит premultiplied — переводим в обычную альфу, как отдаёт холст окна
        CVPixelBufferLockBaseAddress(pb, [])
        var vb = vImage_Buffer(data: CVPixelBufferGetBaseAddress(pb), height: vImagePixelCount(h), width: vImagePixelCount(w), rowBytes: CVPixelBufferGetBytesPerRow(pb))
        vImageUnpremultiplyData_RGBA8888(&vb, &vb, vImage_Flags(kvImageNoFlags)) // альфа последняя — порядок цветов не важен
        CVPixelBufferUnlockBaseAddress(pb, [])
        buffer = pb
    }
    func frame(at ts: Double) -> CVPixelBuffer { lastTs = ts; return buffer }
    func close() {}
}

final class SourceReader: FrameProvider {
    let path: String
    let reader: AVAssetReader
    let out: AVAssetReaderOutput
    var cur: CMSampleBuffer?
    var next: CMSampleBuffer?
    var lastTs = -1.0
    let mode: Int // 0 — как есть 8 бит, 1 — HDR→SDR, 2 — как есть 10 бит (HDR-вывод)
    init(path: String, from: Double, toneMap: Bool = false, tenBit: Bool = false) {
        self.path = path
        mode = toneMap ? 1 : tenBit ? 2 : 0
        let asset = AVURLAsset(url: URL(fileURLWithPath: path))
        let sem = DispatchSemaphore(value: 0)
        var track: AVAssetTrack?
        Task {
            track = try? await asset.loadTracks(withMediaType: .video).first
            sem.signal()
        }
        sem.wait()
        guard let track, let reader = try? AVAssetReader(asset: asset) else { fail("прямой путь: исходник не читается") }
        reader.timeRange = CMTimeRange(start: CMTime(seconds: max(0, from - 0.5), preferredTimescale: 600_000), duration: .positiveInfinity)
        let settings: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: tenBit && !toneMap ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey as String: [:] as [String: Any],
        ]
        let out: AVAssetReaderOutput
        if toneMap {
            // HDR → SDR: видеокомпозиция с цветом BT.709 — система сама сжимает яркость HDR в обычный диапазон
            var vc: AVMutableVideoComposition?
            let s2 = DispatchSemaphore(value: 0)
            Task {
                vc = try? await AVMutableVideoComposition.videoComposition(withPropertiesOf: asset)
                s2.signal()
            }
            s2.wait()
            guard let vc else { fail("прямой путь: HDR не читается") }
            vc.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
            vc.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
            vc.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2
            let o = AVAssetReaderVideoCompositionOutput(videoTracks: [track], videoSettings: settings)
            o.videoComposition = vc
            o.alwaysCopiesSampleData = false
            out = o
        } else {
            let o = AVAssetReaderTrackOutput(track: track, outputSettings: settings)
            o.alwaysCopiesSampleData = false
            out = o
        }
        guard reader.canAdd(out) else { fail("прямой путь: дорожка не читается") }
        reader.add(out)
        guard reader.startReading() else { fail("прямой путь: \(reader.error?.localizedDescription ?? "")") }
        self.reader = reader
        self.out = out
        next = out.copyNextSampleBuffer()
    }
    /// Кадр исходника для времени ts (последний с временем ≤ ts).
    func frame(at ts: Double) -> CVPixelBuffer {
        while let n = next, CMSampleBufferGetPresentationTimeStamp(n).seconds <= ts + 1e-4 {
            cur = n
            next = out.copyNextSampleBuffer()
        }
        if cur == nil { cur = next }
        lastTs = ts
        guard let smp = cur, let img = CMSampleBufferGetImageBuffer(smp) else { fail("прямой путь: нет кадра на \(ts) с") }
        return img
    }
    func close() { reader.cancelReading() }
}
var sources: [FrameProvider?] = [nil, nil] // 0 — основной источник, 1 — второй (кроссфейд)

/// Слой поверх видео (титры, логотипы, картинки): BGRA с premultiplied alpha; nil — слоя нет.
var overlay: CVPixelBuffer?

// ---------------------------------------------------------------- обработка кадра на векторных инструкциях

var srcPools: [String: CVPixelBufferPool] = [:]
func bgraBuffer(_ w: Int, _ h: Int) -> CVPixelBuffer {
    if w == width && h == height {
        var pb: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, bgraPool, &pb)
        return pb!
    }
    let key = "\(w)x\(h)"
    if srcPools[key] == nil {
        var pool: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, nil, [kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey: w,
                                           kCVPixelBufferHeightKey: h, kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary, &pool)
        srcPools[key] = pool
    }
    var pb: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, srcPools[key]!, &pb)
    return pb!
}
func vbuf(_ pb: CVPixelBuffer) -> vImage_Buffer {
    vImage_Buffer(data: CVPixelBufferGetBaseAddress(pb), height: vImagePixelCount(CVPixelBufferGetHeight(pb)),
                  width: vImagePixelCount(CVPixelBufferGetWidth(pb)), rowBytes: CVPixelBufferGetBytesPerRow(pb))
}
var scratch: CVPixelBuffer?

/// Цветовая матрица 3×4 (RGB) → матрица vImage для BGRA в памяти.
func applyMatrix(_ buf: inout vImage_Buffer, _ m: [Double], alpha: Double = 1) {
    let maxc = (m.enumerated().filter { $0.offset % 4 != 3 }.map { abs($0.element) }.max() ?? 1)
    var divisor: Int32 = 4096
    while Double(divisor) * maxc > 32000 && divisor > 16 { divisor /= 2 }
    let d = Double(divisor)
    var mat = [Int16](repeating: 0, count: 16)
    // индексы каналов в памяти BGRA: R=2, G=1, B=0, A=3; mat[источник*4 + приёмник]
    let ch = [2, 1, 0] // строки m: R, G, B; столбцы m: r, g, b
    for row in 0..<3 { for col in 0..<3 { mat[ch[col] * 4 + ch[row]] = Int16((m[row * 4 + col] * d).rounded()) } }
    mat[3 * 4 + 3] = Int16((Double(divisor) * alpha).rounded())
    var bias = [Int32](repeating: 0, count: 4)
    for row in 0..<3 { bias[ch[row]] = Int32((m[row * 4 + 3] * 255 * d).rounded()) }
    vImageMatrixMultiply_ARGB8888(&buf, &buf, &mat, divisor, nil, &bias, vImage_Flags(kvImageNoFlags))
}

/// Обработка исходного кадра: движение/обрезка, эффекты, непрозрачность над чёрным → BGRA размера проекта.
func processFrame(_ img: CVPixelBuffer, _ seg: Segment, _ j: Int) -> CVPixelBuffer {
    let sw = CVPixelBufferGetWidth(img), sh = CVPixelBufferGetHeight(img)
    let out = bgraBuffer(width, height)
    if let xf = seg.at(seg.xf, j) {
        // исходник в BGRA, затем аффинное отображение в кадр с прозрачным фоном (как drawImage с трансформацией)
        let src = bgraBuffer(sw, sh)
        guard VTPixelTransferSessionTransferImage(transferSession(), from: img, to: src) == noErr else { fail("обработка: перевод в RGB") }
        CVPixelBufferLockBaseAddress(src, .readOnly)
        CVPixelBufferLockBaseAddress(out, [])
        var sb = vbuf(src)
        var cx = 0.0, cy = 0.0
        if let c = seg.at(seg.crop, j) {
            // обрезка: используем только часть исходника, сдвигая начало буфера
            let x0 = max(0, min(sw - 1, Int(c[0].rounded()))), y0 = max(0, min(sh - 1, Int(c[1].rounded())))
            let w0 = max(1, min(sw - x0, Int(c[2].rounded()))), h0 = max(1, min(sh - y0, Int(c[3].rounded())))
            sb.data = sb.data.advanced(by: y0 * sb.rowBytes + x0 * 4)
            sb.width = vImagePixelCount(w0)
            sb.height = vImagePixelCount(h0)
            cx = Double(x0); cy = Double(y0)
        }
        var db = vbuf(out)
        // xf отображает пиксели исходника (с учётом обрезки) в кадр; ось Y у программы — вниз, у vImage — вверх:
        // переводим отображение в систему vImage (отражение по Y у исходника и у кадра)
        let a0 = xf[0], b0 = xf[1], c0 = xf[2], d0 = xf[3]
        let tx0 = xf[4] + a0 * cx + c0 * cy, ty0 = xf[5] + b0 * cx + d0 * cy
        let hs = Double(sb.height), hd = Double(height)
        var t = vImage_AffineTransform_Double(a: a0, b: -b0, c: -c0, d: d0, tx: tx0 + c0 * hs, ty: hd - (ty0 + d0 * hs))
        var bg: [UInt8] = [0, 0, 0, 0]
        vImageAffineWarpD_ARGB8888(&sb, &db, nil, &t, &bg, vImage_Flags(kvImageBackgroundColorFill | kvImageHighQualityResampling))
        CVPixelBufferUnlockBaseAddress(src, .readOnly)
    } else {
        guard VTPixelTransferSessionTransferImage(transferSession(), from: img, to: out) == noErr else { fail("обработка: перевод в RGB") }
        CVPixelBufferLockBaseAddress(out, [])
    }
    var b = vbuf(out)
    for op in seg.ops ?? [] {
        switch op.k {
        case "matrix":
            if let m = op.m { applyMatrix(&b, m) }
        case "lut":
            guard let r = op.r, let g = op.g, let bl = op.b else { break }
            let ident = (0..<256).map { UInt8($0) }
            // позиции в памяти BGRA: 0 — B, 1 — G, 2 — R, 3 — A
            vImageTableLookUp_ARGB8888(&b, &b, bl, g, r, ident, vImage_Flags(kvImageNoFlags))
        case "lut3d":
            // 3D LUT из файла .cube: трилинейная интерполяция, как в окне программы
            guard let path = op.path, let lut = loadCube(path) else { break }
            applyCube(&b, lut, op.m?.first ?? 1)
        case "chroma":
            // хромакей: расстояние до цвета фона в плоскости цветности (как в окне программы)
            guard let m = op.m, m.count >= 7 else { break }
            chromaKey(&b, m)
        case "blur":
            let rad = op.radius ?? 0
            if rad < 1 { break }
            if scratch == nil || CVPixelBufferGetWidth(scratch!) != width { scratch = bgraBuffer(width, height) }
            CVPixelBufferLockBaseAddress(scratch!, [])
            var tmp = vbuf(scratch!)
            let k = UInt32(2 * rad + 1)
            for _ in 0..<3 {
                vImageBoxConvolve_ARGB8888(&b, &tmp, nil, 0, 0, k, k, nil, vImage_Flags(kvImageEdgeExtend))
                vImageCopyBuffer(&tmp, &b, 4, vImage_Flags(kvImageNoFlags))
            }
            CVPixelBufferUnlockBaseAddress(scratch!, [])
        default:
            break
        }
    }
    // маска Pan/Crop и переходы «шторка»/«диафрагма» — покрытие пикселя
    let mk = seg.at(seg.mask, j), cl = seg.at(seg.clip, j)
    if mk != nil || cl != nil { applyCoverage(&b, mk, cl) }
    // прозрачность пикселя и непрозрачность события над чёрным фоном
    vImagePremultiplyData_RGBA8888(&b, &b, vImage_Flags(kvImageNoFlags))
    if let a = seg.at(seg.alpha, j), a < 0.9999 { applyMatrix(&b, [a, 0, 0, 0, 0, a, 0, 0, 0, 0, a, 0], alpha: a) }
    CVPixelBufferUnlockBaseAddress(out, [])
    return out
}

/// 3D LUT: размер, значения (r быстрее всего), область определения.
struct Cube { let n: Int; let data: [Float]; let lo: [Float]; let hi: [Float] }
var cubes: [String: Cube] = [:]

func loadCube(_ path: String) -> Cube? {
    if let c = cubes[path] { return c }
    guard let text = try? String(contentsOfFile: path, encoding: .utf8) else { return nil }
    var n = 0
    var lo: [Float] = [0, 0, 0], hi: [Float] = [1, 1, 1]
    var vals: [Float] = []
    vals.reserveCapacity(110_000)
    for raw in text.split(whereSeparator: \.isNewline) {
        let line = raw.trimmingCharacters(in: .whitespaces)
        if line.isEmpty || line.hasPrefix("#") { continue }
        let parts = line.split(whereSeparator: { $0 == " " || $0 == "\t" })
        let head = parts.first.map { $0.uppercased() } ?? ""
        if head == "LUT_3D_SIZE", parts.count > 1 { n = Int(parts[1]) ?? 0 }
        else if head == "DOMAIN_MIN", parts.count > 3 { lo = parts[1...3].compactMap { Float($0) } }
        else if head == "DOMAIN_MAX", parts.count > 3 { hi = parts[1...3].compactMap { Float($0) } }
        else if let f = parts.first?.first, f.isNumber || f == "-" || f == "." || f == "+", parts.count >= 3 {
            for k in 0..<3 { vals.append(Float(parts[k]) ?? 0) }
        }
    }
    guard n >= 2, vals.count >= n * n * n * 3, lo.count == 3, hi.count == 3 else { return nil }
    let c = Cube(n: n, data: Array(vals.prefix(n * n * n * 3)), lo: lo, hi: hi)
    cubes[path] = c
    return c
}

/// LUT по BGRA (не premultiplied), mix — смешивание с исходником.
func applyCube(_ b: inout vImage_Buffer, _ c: Cube, _ mixD: Double) {
    let w = Int(b.width), h = Int(b.height), rb = b.rowBytes
    let base = b.data.assumingMemoryBound(to: UInt8.self)
    let n = c.n, nf = Float(n - 1), mix = Float(max(0, min(1, mixD)))
    c.data.withUnsafeBufferPointer { d in
        DispatchQueue.concurrentPerform(iterations: h) { y in
            let row = base + y * rb
            for x in 0..<w {
                let p = row + x * 4 // B G R A
                if p[3] == 0 { continue }
                // без выделения памяти на пиксель: всё в локальных переменных
                let sr = Float(p[2]) / 255, sg = Float(p[1]) / 255, sb = Float(p[0]) / 255
                let fx = min(nf, max(0, (sr - c.lo[0]) / (c.hi[0] - c.lo[0]) * nf))
                let fy = min(nf, max(0, (sg - c.lo[1]) / (c.hi[1] - c.lo[1]) * nf))
                let fz = min(nf, max(0, (sb - c.lo[2]) / (c.hi[2] - c.lo[2]) * nf))
                let x0 = Int(fx), y0 = Int(fy), z0 = Int(fz)
                let x1 = min(n - 1, x0 + 1), y1 = min(n - 1, y0 + 1), z1 = min(n - 1, z0 + 1)
                let dx = fx - Float(x0), dy = fy - Float(y0), dz = fz - Float(z0)
                let i000 = (x0 + y0 * n + z0 * n * n) * 3, i100 = (x1 + y0 * n + z0 * n * n) * 3
                let i010 = (x0 + y1 * n + z0 * n * n) * 3, i110 = (x1 + y1 * n + z0 * n * n) * 3
                let i001 = (x0 + y0 * n + z1 * n * n) * 3, i101 = (x1 + y0 * n + z1 * n * n) * 3
                let i011 = (x0 + y1 * n + z1 * n * n) * 3, i111 = (x1 + y1 * n + z1 * n * n) * 3
                for ch in 0..<3 {
                    let c00 = d[i000 + ch] * (1 - dx) + d[i100 + ch] * dx
                    let c10 = d[i010 + ch] * (1 - dx) + d[i110 + ch] * dx
                    let c01 = d[i001 + ch] * (1 - dx) + d[i101 + ch] * dx
                    let c11 = d[i011 + ch] * (1 - dx) + d[i111 + ch] * dx
                    let v = (c00 * (1 - dy) + c10 * dy) * (1 - dz) + (c01 * (1 - dy) + c11 * dy) * dz
                    let srcv = ch == 0 ? sr : ch == 1 ? sg : sb
                    let out = srcv * (1 - mix) + v * mix
                    p[2 - ch] = UInt8(max(0, min(255, (out * 255).rounded())))
                }
            }
        }
    }
}

/// Хромакей по BGRA (не premultiplied): m = [R, G, B фона 0..255, допуск, мягкость, подавление ореола, сила].
func chromaKey(_ b: inout vImage_Buffer, _ m: [Double]) {
    let cbF = { (r: Double, g: Double, bl: Double) in -0.1146 * r - 0.3854 * g + 0.5 * bl }
    let crF = { (r: Double, g: Double, bl: Double) in 0.5 * r - 0.4542 * g - 0.0458 * bl }
    let kcb = cbF(m[0], m[1], m[2]), kcr = crF(m[0], m[1], m[2])
    let tol = m[3] * 180, soft = max(1, m[4] * 180), spill = m[5], mix = max(0, min(1, m[6]))
    let dom = m[1] >= m[0] && m[1] >= m[2] ? 1 : (m[2] >= m[0] ? 2 : 0) // доминирующий канал фона: R=0 G=1 B=2
    let w = Int(b.width), h = Int(b.height), rb = b.rowBytes
    let base = b.data.assumingMemoryBound(to: UInt8.self)
    DispatchQueue.concurrentPerform(iterations: h) { y in
        let row = base + y * rb
        for x in 0..<w {
            let p = row + x * 4 // B G R A
            if p[3] == 0 { continue }
            let r = Double(p[2]), g = Double(p[1]), bl = Double(p[0])
            let dist = hypot(cbF(r, g, bl) - kcb, crF(r, g, bl) - kcr)
            let a = dist <= tol ? 0 : dist >= tol + soft ? 1 : (dist - tol) / soft
            let alpha = 1 - mix * (1 - a)
            p[3] = UInt8(max(0, min(255, (Double(p[3]) * alpha).rounded(.towardZero))))
            if spill > 0 {
                // подавление ореола без временных массивов: только доминирующий канал фона
                let v0 = dom == 0 ? r : dom == 1 ? g : bl
                let other = dom == 0 ? (g + bl) / 2 : dom == 1 ? (r + bl) / 2 : (r + g) / 2
                if v0 > other {
                    let nv = UInt8(max(0, min(255, v0 - (v0 - other) * spill * mix)))
                    p[dom == 0 ? 2 : dom == 1 ? 1 : 0] = nv
                }
            }
        }
    }
}

/// Покрытие пикселя маской (с растушёвкой — как размытая тень фигуры) и переходом; умножается на альфу.
func applyCoverage(_ b: inout vImage_Buffer, _ mk: [Double]?, _ cl: [Double]?) {
    let w = Int(b.width), h = Int(b.height), rb = b.rowBytes
    let base = b.data.assumingMemoryBound(to: UInt8.self)
    let W = Double(w), H = Double(h)
    DispatchQueue.concurrentPerform(iterations: h) { yi in
        let row = base + yi * rb
        let py = Double(yi) + 0.5
        for xi in 0..<w {
            let px = Double(xi) + 0.5
            var cov = 1.0
            if let m = mk, m[0] != 0 {
                // точка кадра → координаты события (обратное движение), расстояние до края фигуры
                let x = m[7] * px + m[9] * py + m[11] - m[2], y = m[8] * px + m[10] * py + m[12] - m[3]
                let hw = m[4], hh = m[5]
                var d: Double
                if m[0] == 2 {
                    let rr = sqrt((x * x) / (hw * hw) + (y * y) / (hh * hh))
                    let g = sqrt(pow(x / (hw * hw), 2) + pow(y / (hh * hh), 2)) / max(rr, 1e-9)
                    d = (1 - rr) / max(g, 1e-9)
                } else {
                    let dx = abs(x) - hw, dy = abs(y) - hh
                    d = dx > 0 || dy > 0 ? -hypot(max(dx, 0), max(dy, 0)) : min(-dx, -dy)
                }
                // масштаб движения: расстояние в пикселях кадра
                let sc = sqrt(abs(m[7] * m[10] - m[8] * m[9]))
                d /= max(sc, 1e-9)
                let sigma = m[6]
                var inside = sigma < 0.5 ? max(0, min(1, d + 0.5)) : 0.5 * erfc(-d / (sigma * 1.41421356))
                if m[1] == 1 { inside = 1 - inside }
                cov *= inside
            }
            if let c = cl, c[0] != 0 {
                let p = c[1]
                if c[0] == 1 { cov *= max(0, min(1, W * p - px + 0.5)) }
                else {
                    let r = p * hypot(W, H) / 2
                    cov *= max(0, min(1, r - hypot(px - W / 2, py - H / 2) + 0.5))
                }
            }
            if cov < 0.9999 { let p = row + xi * 4; p[3] = UInt8((Double(p[3]) * cov).rounded(.towardZero)) }
        }
    }
}

/// Наложить слой поверх (premultiplied BGRA) на кадр BGRA.
func blendOverlay(_ dst: CVPixelBuffer) {
    guard let ov = overlay else { return }
    CVPixelBufferLockBaseAddress(dst, [])
    CVPixelBufferLockBaseAddress(ov, .readOnly)
    var top = vbuf(ov)
    var bot = vbuf(dst)
    vImagePremultipliedAlphaBlend_BGRA8888(&top, &bot, &bot, vImage_Flags(kvImageNoFlags))
    CVPixelBufferUnlockBaseAddress(ov, .readOnly)
    CVPixelBufferUnlockBaseAddress(dst, [])
}

/// Кадр исходника + слой поверх → буфер для кодера.
func composeFrame(_ img: CVPixelBuffer) -> CVPixelBuffer {
    let sameSize = CVPixelBufferGetWidth(img) == width && CVPixelBufferGetHeight(img) == height
    guard let ov = overlay else {
        // SD-исходник (матрица BT.601): перевод в BT.709, которым помечен файл, — иначе оттенки сдвигаются
        let m = CVBufferCopyAttachment(img, kCVImageBufferYCbCrMatrixKey, nil) as? String
        let sd = m != nil && m != (kCVImageBufferYCbCrMatrix_ITU_R_709_2 as String)
        if sameSize && !sd { return img }
        if hdrMode != nil { return img } // масштаб и цвет переведёт toHDR при кодировании
        if sd {
            VTSessionSetProperty(transferSession(), key: kVTPixelTransferPropertyKey_DestinationYCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_709_2)
            VTSessionSetProperty(transferSession(), key: kVTPixelTransferPropertyKey_DestinationColorPrimaries, value: kCVImageBufferColorPrimaries_ITU_R_709_2)
            VTSessionSetProperty(transferSession(), key: kVTPixelTransferPropertyKey_DestinationTransferFunction, value: kCVImageBufferTransferFunction_ITU_R_709_2)
        }
        // другой размер — аппаратное масштабирование в размер проекта
        guard let pool = VTCompressionSessionGetPixelBufferPool(vt) else { fail("нет пула кадров") }
        var dst: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &dst)
        guard let dst, VTPixelTransferSessionTransferImage(transferSession(), from: img, to: dst) == noErr else { fail("прямой путь: масштабирование") }
        return dst
    }
    // со слоем: кадр в BGRA (с масштабированием), затем наложение слоя на векторных инструкциях
    var dst: CVPixelBuffer?
    CVPixelBufferPoolCreatePixelBuffer(nil, bgraPool, &dst)
    guard let dst, VTPixelTransferSessionTransferImage(transferSession(), from: img, to: dst) == noErr else { fail("прямой путь: перевод кадра в RGB") }
    CVPixelBufferLockBaseAddress(dst, [])
    CVPixelBufferLockBaseAddress(ov, .readOnly)
    var top = vImage_Buffer(data: CVPixelBufferGetBaseAddress(ov), height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: CVPixelBufferGetBytesPerRow(ov))
    var bot = vImage_Buffer(data: CVPixelBufferGetBaseAddress(dst), height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: CVPixelBufferGetBytesPerRow(dst))
    vImagePremultipliedAlphaBlend_BGRA8888(&top, &bot, &bot, vImage_Flags(kvImageNoFlags))
    CVPixelBufferUnlockBaseAddress(ov, .readOnly)
    CVPixelBufferUnlockBaseAddress(dst, [])
    return dst
}

/// Читатель источника для роли (0/1): кусок, идущий подряд в том же файле, продолжает чтение без перемотки.
func reader(_ role: Int, _ seg: Segment) -> FrameProvider {
    let step = (seg.rate ?? 1) / fps
    // HDR-вывод: HDR-исходник без обработки и слоя читается как есть в 10 битах, иначе — переводится в SDR
    let keepHDR = hdrMode != nil && seg.tm == true && !needsProcessing(seg) && overlay == nil && role == 0
    let toneMap = (seg.tm ?? false) && !keepHDR
    let mode = toneMap ? 1 : keepHDR ? 2 : 0
    // продолжаем чтение, если кусок идёт вперёд по тому же файлу недалеко (кривая скорости меняет шаг от кадра к кадру)
    if let s = sources[role], s.path == seg.path, (s as? SourceReader)?.mode ?? mode == mode,
       (s is ImageSource) || (s.lastTs >= 0 && seg.start > s.lastTs - step * 0.5 && seg.start - s.lastTs < 2.0) { return s }
    sources[role]?.close()
    let r: FrameProvider = seg.img == true ? ImageSource(path: seg.path) : SourceReader(path: seg.path, from: seg.start, toneMap: toneMap, tenBit: keepHDR)
    sources[role] = r
    return r
}

func needsProcessing(_ seg: Segment) -> Bool {
    seg.ops?.isEmpty == false || seg.xf != nil || (seg.alpha?.contains { $0 < 0.9999 } ?? false) || seg.b != nil || seg.mask != nil || seg.clip != nil
}

func directSegment(_ seg: Segment, firstIndex: Int, key: Bool) {
    let step = (seg.rate ?? 1) / fps
    let src = reader(0, seg)
    let top = seg.b?.first
    let srcB = top.map { reader(1, $0) }
    let processed = needsProcessing(seg)
    for j in 0..<seg.frames {
        let img = src.frame(at: seg.start + Double(j) * step)
        if processed {
            let pb = processFrame(img, seg, j)
            if let top, let srcB {
                // кроссфейд: второй источник со своей непрозрачностью поверх первого
                let imgB = srcB.frame(at: top.start + Double(j) * (top.rate ?? 1) / fps)
                let pbB = processFrame(imgB, top, j)
                CVPixelBufferLockBaseAddress(pb, [])
                CVPixelBufferLockBaseAddress(pbB, .readOnly)
                var t = vbuf(pbB)
                var d = vbuf(pb)
                vImagePremultipliedAlphaBlend_BGRA8888(&t, &d, &d, vImage_Flags(kvImageNoFlags))
                CVPixelBufferUnlockBaseAddress(pbB, .readOnly)
                CVPixelBufferUnlockBaseAddress(pb, [])
            }
            blendOverlay(pb)
            // кадр над чёрным фоном непрозрачен: альфа-канал — 255, чтобы кодер не учитывал её второй раз
            CVPixelBufferLockBaseAddress(pb, [])
            var ob = vbuf(pb)
            vImageOverwriteChannelsWithScalar_ARGB8888(255, &ob, &ob, 0x1, vImage_Flags(kvImageNoFlags))
            CVPixelBufferUnlockBaseAddress(pb, [])
            encode(pb, index: firstIndex + j, key: key && j == 0)
        } else {
            encode(composeFrame(img), index: firstIndex + j, key: key && j == 0)
        }
    }
    if top == nil { sources[1]?.close(); sources[1] = nil }
}

loop: while readExact(&header, 10) {
    let type = header[0], flags = header[1]
    let index = Int(UInt32(header[2]) | UInt32(header[3]) << 8 | UInt32(header[4]) << 16 | UInt32(header[5]) << 24)
    let len = Int(UInt32(header[6]) | UInt32(header[7]) << 8 | UInt32(header[8]) << 16 | UInt32(header[9]) << 24)
    switch type {
    case 1:
        guard len == frameBytes, readExact(&rgba, len) else { fail("неверный размер кадра \(len)") }
        var pb: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, bgraPool, &pb)
        guard let pb else { fail("нет кадрового буфера") }
        CVPixelBufferLockBaseAddress(pb, [])
        // RGBA → BGRA на векторных инструкциях (Accelerate)
        rgba.withUnsafeMutableBytes { src in
            var s = vImage_Buffer(data: src.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
            var d = vImage_Buffer(data: CVPixelBufferGetBaseAddress(pb), height: vImagePixelCount(height), width: vImagePixelCount(width),
                                  rowBytes: CVPixelBufferGetBytesPerRow(pb))
            let map: [UInt8] = [2, 1, 0, 3]
            vImagePermuteChannels_ARGB8888(&s, &d, map, vImage_Flags(kvImageNoFlags))
        }
        CVPixelBufferUnlockBaseAddress(pb, [])
        encode(pb, index: index, key: (flags & 1) != 0)
    case 7:
        // неизменный кадр (заставка, титры на фоне): первые 4 байта — число кадров, затем RGBA; кодируется n раз
        guard len == 4 + frameBytes else { fail("неверный размер неизменного кадра \(len)") }
        var cnt = [UInt8](repeating: 0, count: 4)
        guard readExact(&cnt, 4), readExact(&rgba, frameBytes) else { fail("обрыв неизменного кадра") }
        let n = Int(UInt32(cnt[0]) | UInt32(cnt[1]) << 8 | UInt32(cnt[2]) << 16 | UInt32(cnt[3]) << 24)
        var pb: CVPixelBuffer?
        CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary, &pb)
        guard let pb else { fail("нет кадрового буфера") }
        CVPixelBufferLockBaseAddress(pb, [])
        rgba.withUnsafeMutableBytes { src in
            var sb = vImage_Buffer(data: src.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
            var d = vImage_Buffer(data: CVPixelBufferGetBaseAddress(pb), height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: CVPixelBufferGetBytesPerRow(pb))
            let map: [UInt8] = [2, 1, 0, 3]
            vImagePermuteChannels_ARGB8888(&sb, &d, map, vImage_Flags(kvImageNoFlags))
        }
        CVPixelBufferUnlockBaseAddress(pb, [])
        for k in 0..<n { encode(pb, index: index + k, key: (flags & 1) != 0 && k == 0) }
    case 6:
        // слой поверх видео для следующих кусков прямого пути: RGBA ширина×высота; длина 0 — убрать слой
        if len == 0 { overlay = nil; break }
        guard len == frameBytes, readExact(&rgba, len) else { fail("неверный размер слоя \(len)") }
        var pb: CVPixelBuffer?
        CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, nil, &pb)
        guard let pb else { fail("нет буфера слоя") }
        CVPixelBufferLockBaseAddress(pb, [])
        rgba.withUnsafeMutableBytes { src in
            var sbuf = vImage_Buffer(data: src.baseAddress, height: vImagePixelCount(height), width: vImagePixelCount(width), rowBytes: width * 4)
            vImagePremultiplyData_RGBA8888(&sbuf, &sbuf, vImage_Flags(kvImageNoFlags))
            var d = vImage_Buffer(data: CVPixelBufferGetBaseAddress(pb), height: vImagePixelCount(height), width: vImagePixelCount(width),
                                  rowBytes: CVPixelBufferGetBytesPerRow(pb))
            let map: [UInt8] = [2, 1, 0, 3]
            vImagePermuteChannels_ARGB8888(&sbuf, &d, map, vImage_Flags(kvImageNoFlags))
        }
        CVPixelBufferUnlockBaseAddress(pb, [])
        overlay = pb
    case 5:
        // кусок прямого пути: JSON {path, start, frames, rate}
        var buf = [UInt8](repeating: 0, count: len)
        guard readExact(&buf, len), let seg = try? JSONDecoder().decode(Segment.self, from: Data(buf)) else { fail("неверный кусок прямого пути") }
        directSegment(seg, firstIndex: index, key: (flags & 1) != 0)
    case 2:
        var buf = [UInt8](repeating: 0, count: len)
        guard readExact(&buf, len) else { fail("обрыв звука") }
        buf.withUnsafeBytes { appendAudio($0, firstSample: index) }
    case 3:
        break loop
    default:
        fail("неизвестное сообщение \(type)")
    }
}

guard frames > 0 else { fail("нет кадров") }
VTCompressionSessionCompleteFrames(vt, untilPresentationTimeStamp: .invalid)
VTCompressionSessionInvalidate(vt)
if let e = writeError { fail(e) }
let done = DispatchSemaphore(value: 0)
writerQueue.sync {
    videoInput?.markAsFinished()
    audioInput?.markAsFinished()
    writer.finishWriting { done.signal() }
}
done.wait()
guard writer.status == .completed else { fail("файл не записан: \(writer.error?.localizedDescription ?? "")") }
let size = (try? FileManager.default.attributesOfItem(atPath: outURL.path)[.size] as? Int) ?? 0
print("done \(size) \(frames) \(rateMode)")
fflush(stdout)
