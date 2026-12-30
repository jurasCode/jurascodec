// Видеоанализ и прокси в jcenc: создание прокси, проверка исходника, стабилизация (Vision) и авто-кадр по лицу.

import AVFoundation
import Foundation
import Vision
import ImageIO

// Миниатюры по конкретным таймкодам. Не зависят от видимости окна WebKit.
func runThumbs(_ src: String, _ opts: [String: String]) -> Never {
    let times = opt(opts, "times").split(separator: ",").compactMap { Double($0) }
    guard !times.isEmpty, times.count <= 48, times.allSatisfy({ $0.isFinite && $0 >= 0 && $0 < 1e9 })
    else { fail("проверьте время миниатюр") }
    let asset = AVURLAsset(url: URL(fileURLWithPath: src))
    let g = AVAssetImageGenerator(asset: asset)
    g.appliesPreferredTrackTransform = true
    g.maximumSize = CGSize(width: 256, height: 224)
    g.requestedTimeToleranceBefore = .zero
    g.requestedTimeToleranceAfter = .zero
    var thumbnails: [[String:Any]] = []
    for seconds in times {
        autoreleasepool {
            let time = CMTime(seconds: seconds, preferredTimescale: 600_000)
            guard let cg = try? g.copyCGImage(at: time, actualTime: nil) else { return }
            let data = NSMutableData()
            guard let image = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return }
            CGImageDestinationAddImage(image, cg, [kCGImageDestinationLossyCompressionQuality: 0.79] as CFDictionary)
            guard CGImageDestinationFinalize(image) else { return }
            thumbnails.append(["t": seconds, "src": "data:image/jpeg;base64," + data.base64EncodedString()])
        }
    }
    guard let data = try? JSONSerialization.data(withJSONObject: thumbnails) else { fail("миниатюры") }
    FileHandle.standardOutput.write(data)
    exit(0)
}

func runProxy(_ src: String, _ opts: [String: String]) -> Never {
    let dst = URL(fileURLWithPath: opt(opts, "out"))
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

func runProbe(_ src: String) -> Never {
    let asset = AVURLAsset(url: URL(fileURLWithPath: src))
    let sem = DispatchSemaphore(value: 0)
    var line = "probe 0 0 0"
    Task {
        if let t = try? await asset.loadTracks(withMediaType: .video).first,
           let (size, tr, fmts) = try? await t.load(.naturalSize, .preferredTransform, .formatDescriptions) {
            let hdr = fmts.contains { f in
                let tf = CMFormatDescriptionGetExtension(f, extensionKey: kCMFormatDescriptionExtension_TransferFunction) as? String
                return tf == (kCVImageBufferTransferFunction_ITU_R_2100_HLG as String) || tf == (kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ as String)
            }
            line = "probe \(Int(size.width)) \(Int(size.height)) 1 \(tr.a) \(tr.b) \(tr.c) \(tr.d) \(tr.tx) \(tr.ty) \(hdr ? 1 : 0)"
        }
        sem.signal()
    }
    sem.wait()
    print(line)
    exit(0)
}

func runStabilize(_ src: String, _ opts: [String: String]) -> Never {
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
    if dur > 0 {
        reader.timeRange = CMTimeRange(start: CMTime(seconds: from, preferredTimescale: 600_000), duration: CMTime(seconds: dur, preferredTimescale: 600_000))
    }
    let aw = 480, ah = max(2, Int(Double(aw) * Double(size.height) / Double(size.width)) & ~1)
    let out = AVAssetReaderTrackOutput(track: track, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: aw,
        kCVPixelBufferHeightKey as String: ah,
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
            let req = VNTranslationalImageRegistrationRequest(targetedCVPixelBuffer: p)
            let h = VNImageRequestHandler(cvPixelBuffer: img)
            try? h.perform([req])
            if let o = req.results?.first as? VNImageTranslationAlignmentObservation {
                cx += Double(o.alignmentTransform.tx) * k
                cy -= Double(o.alignmentTransform.ty) * k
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

func runTrack(_ src: String, _ opts: [String: String]) -> Never {
    let from = Double(opts["from"] ?? "0") ?? 0, dur = Double(opts["dur"] ?? "0") ?? 0
    let rate = max(1, Double(opts["rate"] ?? "6") ?? 6)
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
    guard let track, size.width > 0, let reader = try? AVAssetReader(asset: asset) else { fail("кадрирование: видео не читается") }
    if dur > 0 {
        reader.timeRange = CMTimeRange(start: CMTime(seconds: from, preferredTimescale: 600_000), duration: CMTime(seconds: dur, preferredTimescale: 600_000))
    }
    let aw = 480, ah = max(2, Int(Double(aw) * Double(size.height) / Double(size.width)) & ~1)
    let out = AVAssetReaderTrackOutput(track: track, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: aw,
        kCVPixelBufferHeightKey as String: ah,
    ])
    out.alwaysCopiesSampleData = false
    reader.add(out)
    guard reader.startReading() else { fail("кадрирование: \(reader.error?.localizedDescription ?? "")") }
    var ts: [Double] = [], xs: [Double] = [], ys: [Double] = [], ks: [Int] = []
    var next = -1.0
    while let smp = out.copyNextSampleBuffer() {
        let t = CMSampleBufferGetPresentationTimeStamp(smp).seconds
        if t < next { continue }
        next = t + 1 / rate
        guard let img = CMSampleBufferGetImageBuffer(smp) else { continue }
        let h = VNImageRequestHandler(cvPixelBuffer: img)
        let faces = VNDetectFaceRectanglesRequest()
        try? h.perform([faces])
        var cx = 0.5, cy = 0.5, kind = 2
        if let f = (faces.results ?? []).max(by: { $0.boundingBox.width * $0.boundingBox.height < $1.boundingBox.width * $1.boundingBox.height }) {
            cx = Double(f.boundingBox.midX); cy = 1 - Double(f.boundingBox.midY); kind = 0
        } else {
            let sal = VNGenerateAttentionBasedSaliencyImageRequest()
            try? h.perform([sal])
            if let o = (sal.results?.first as? VNSaliencyImageObservation)?.salientObjects, !o.isEmpty {
                var sx = 0.0, sy = 0.0, sw = 0.0
                for b in o {
                    let w = Double(b.boundingBox.width * b.boundingBox.height) * Double(b.confidence) + 1e-6
                    sx += Double(b.boundingBox.midX) * w; sy += Double(b.boundingBox.midY) * w; sw += w
                }
                cx = sx / sw; cy = 1 - sy / sw; kind = 1
            }
        }
        ts.append(t); xs.append(cx); ys.append(cy); ks.append(kind)
    }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: ["t": ts, "x": xs, "y": ys, "k": ks] as [String: Any]))
    exit(0)
}

/// Границы резких склеек. Считаем гистограмму в маленьком RGB-кубе,
/// добавляем разницу соответствующих пикселей. Сравнение через один
/// кадр отсеивает короткие вспышки, после которых вернулся прежний план.
private struct SceneFrame {
    let time: Double
    let hist: [Int]
    let pixels: [UInt8]

    init?(_ sample: CMSampleBuffer) {
        guard let image = CMSampleBufferGetImageBuffer(sample),
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        let w = CVPixelBufferGetWidth(image), h = CVPixelBufferGetHeight(image)
        let row = CVPixelBufferGetBytesPerRow(image)
        guard w > 0, h > 0, let data = CVPixelBufferGetBaseAddress(image)?.assumingMemoryBound(to: UInt8.self) else { return nil }
        var counts = [Int](repeating: 0, count: 512)
        var samples = [UInt8]()
        samples.reserveCapacity(32*18*3)
        for y in 0..<18 {
            let at = (2*y+1) * h / 36 * row
            for x in 0..<32 {
                let i = at + (2*x+1) * w / 64 * 4
                let b = data[i], g = data[i + 1], r = data[i + 2]
                counts[(Int(r)>>5)*64 + (Int(g)>>5)*8 + (Int(b)>>5)] += 1
                samples.append(r); samples.append(g); samples.append(b)
            }
        }
        time = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        hist = counts
        pixels = samples
    }

    func difference(_ other: SceneFrame) -> Double {
        var changed = 0, intensity = 0
        for i in hist.indices { changed += abs(hist[i] - other.hist[i]) }
        for i in pixels.indices { intensity += abs(Int(pixels[i]) - Int(other.pixels[i])) }
        return 0.62 * Double(changed) / (2*32*18) + 0.38 * Double(intensity) / Double(pixels.count * 255)
    }
}

func runScenes(_ src: String, _ opts: [String:String]) -> Never {
    let start = Double(opts["from"] ?? "0") ?? 0
    let duration = Double(opts["dur"] ?? "0") ?? 0
    let threshold = min(0.9, max(0.08, Double(opts["threshold"] ?? "") ?? 0.34))
    let asset = AVURLAsset(url: URL(fileURLWithPath: src))
    let ready = DispatchSemaphore(value: 0)
    var video: AVAssetTrack?
    Task {
        video = try? await asset.loadTracks(withMediaType: .video).first
        ready.signal()
    }
    ready.wait()
    guard let video, let reader = try? AVAssetReader(asset: asset) else { fail("Не удалось открыть видеодорожку") }
    if duration > 0 {
        reader.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600_000),
            duration: CMTime(seconds: duration, preferredTimescale: 600_000))
    }
    let output = AVAssetReaderTrackOutput(track: video, outputSettings: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: 160, kCVPixelBufferHeightKey as String: 90
    ])
    output.alwaysCopiesSampleData = false
    guard reader.canAdd(output) else { fail("Формат не подходит для анализа сцен") }
    reader.add(output)
    guard reader.startReading() else { fail("Ошибка декодирования при поиске сцен") }
    var prev: SceneFrame?, before: SceneFrame?
    var cuts = [Double]()
    var last = start, flash = false
    while let sample = output.copyNextSampleBuffer() {
        guard let current = SceneFrame(sample), current.time.isFinite else { continue }
        if let a = before, let b = prev {
            let d = a.difference(b)
            let returning = d >= threshold && a.difference(current) < threshold * 0.48
            if !flash && !returning && d >= threshold && b.time-last >= 0.2 {
                cuts.append(b.time)
                last = b.time
            }
            flash = returning
        }
        before = prev
        prev = current
    }
    guard reader.status == .completed, prev != nil else { fail("Не удалось прочитать все кадры для анализа") }
    guard let result = try? JSONEncoder().encode(cuts) else { fail("Ошибка обработки границ сцен") }
    FileHandle.standardOutput.write(result)
    exit(0)
}
