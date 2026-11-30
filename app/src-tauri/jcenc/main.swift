// jcenc — кодировщик jurasCodec (бета).
//
// Принимает кадры RGBA и звук PCM через stdin, кодирует видео аппаратным HEVC/H.264
// (VideoToolbox, Media Engine Apple Silicon) в режиме постоянного качества с потолком битрейта,
// ставит ключевые кадры на монтажных склейках и пишет MP4 через AVAssetWriter.
//
// Протокол stdin: заголовок 10 байт little-endian — тип u8, флаги u8, индекс u32, длина u32 — затем данные.
//   тип 1 — кадр RGBA (ширина×высота×4), флаг 1 — принудительный ключевой кадр, индекс — номер кадра
//   тип 4 — кадр NV12 (Y ширина×высота, затем UV ширина×высота/2), флаги и индекс как у типа 1
//   тип 2 — звук PCM float32 с чередованием каналов (индекс — номер первого сэмпла)
//   тип 3 — конец
// stdout: строки «ready», «done <байт>»; ошибки — в stderr, код выхода ≠ 0.

import AVFoundation
import Accelerate
import Foundation
import VideoToolbox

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
    kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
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
    _ = set(kVTCompressionPropertyKey_ProfileLevel, codec == "h264" ? kVTProfileLevel_H264_High_AutoLevel : kVTProfileLevel_HEVC_Main_AutoLevel)
    _ = set(kVTCompressionPropertyKey_AllowFrameReordering, true) // B-кадры
}
_ = set(kVTCompressionPropertyKey_ExpectedFrameRate, fps)
_ = set(kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, 2.0)
_ = set(kVTCompressionPropertyKey_ColorPrimaries, kCVImageBufferColorPrimaries_ITU_R_709_2)
_ = set(kVTCompressionPropertyKey_TransferFunction, kCVImageBufferTransferFunction_ITU_R_709_2)
_ = set(kVTCompressionPropertyKey_YCbCrMatrix, kCVImageBufferYCbCrMatrix_ITU_R_709_2)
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

loop: while readExact(&header, 10) {
    let type = header[0], flags = header[1]
    let index = Int(UInt32(header[2]) | UInt32(header[3]) << 8 | UInt32(header[4]) << 16 | UInt32(header[5]) << 24)
    let len = Int(UInt32(header[6]) | UInt32(header[7]) << 8 | UInt32(header[8]) << 16 | UInt32(header[9]) << 24)
    switch type {
    case 1, 4:
        var pb: CVPixelBuffer?
        if type == 4 {
            // NV12 (YUV 4:2:0 BT.709, видеодиапазон) — родной формат аппаратного кодера, без конвертации
            guard len == width * height * 3 / 2, readExact(&rgba, len) else { fail("неверный размер кадра NV12 \(len)") }
            guard let pool = VTCompressionSessionGetPixelBufferPool(vt) else { fail("нет пула кадров") }
            CVPixelBufferPoolCreatePixelBuffer(nil, pool, &pb)
            guard let pb else { fail("нет кадрового буфера") }
            CVPixelBufferLockBaseAddress(pb, [])
            rgba.withUnsafeBytes { src in
                for plane in 0..<2 {
                    let rows = plane == 0 ? height : height / 2
                    let dst = CVPixelBufferGetBaseAddressOfPlane(pb, plane)!
                    let stride = CVPixelBufferGetBytesPerRowOfPlane(pb, plane)
                    let off = plane == 0 ? 0 : width * height
                    for r in 0..<rows { memcpy(dst + r * stride, src.baseAddress! + off + r * width, width) }
                }
            }
            CVPixelBufferUnlockBaseAddress(pb, [])
            CVBufferSetAttachment(pb, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
            CVBufferSetAttachment(pb, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
            CVBufferSetAttachment(pb, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
        } else {
        guard len == frameBytes, readExact(&rgba, len) else { fail("неверный размер кадра \(len)") }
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
        }
        guard let pb else { fail("нет кадра") }
        let pts = CMTime(value: CMTimeValue(Int64(index) * fpsDen), timescale: fpsNum)
        let dur = CMTime(value: CMTimeValue(fpsDen), timescale: fpsNum)
        let props: CFDictionary? = (flags & 1) != 0 ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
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
