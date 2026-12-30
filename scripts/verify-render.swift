// Проверка синтетического теста с сигналом reference.wav, повторяемым каждые 20 с. Не применять критерий тишины к обычному монтажу.
// xcrun swift scripts/verify-render.swift FILE FRAMES FPS WIDTH HEIGHT [audio|cuts]
import Foundation
import AVFoundation

func fail(_ reason:String) -> Never {
    FileHandle.standardError.write(Data((reason+"\n").utf8))
    exit(1)
}
let args = CommandLine.arguments
guard args.count >= 6, let frames=Int(args[2]), let fps=Double(args[3]),
      let width=Int(args[4]), let height=Int(args[5]), frames>0, fps>0 else { fail("FILE FRAMES FPS WIDTH HEIGHT [audio]") }
let asset = AVURLAsset(url:URL(fileURLWithPath:args[1]))
func scan(_ track:AVAssetTrack,_ settings:[String:Any]?,_ block:(CMSampleBuffer)->Void) throws {
    let reader=try AVAssetReader(asset:asset)
    let out=AVAssetReaderTrackOutput(track:track,outputSettings:settings)
    out.alwaysCopiesSampleData=false
    reader.add(out)
    guard reader.startReading() else { fail("Не удалось начать чтение") }
    while autoreleasepool(invoking:{ () -> Bool in
        guard let sample=out.copyNextSampleBuffer() else {return false}
        block(sample)
        return true
    }) {}
    guard reader.status == .completed else { fail("Чтение оборвалось: \(String(describing:reader.error))") }
}
guard let video=asset.tracks(withMediaType:.video).first else { fail("Нет видео") }
var indices=Set<Int>(),bad=0
try scan(video,nil){sample in
    guard CMSampleBufferGetNumSamples(sample)>0 else {return}
    // Учитываем смещение начала дорожки при переупорядочивании B-кадров.
    let pos=CMSampleBufferGetOutputPresentationTimeStamp(sample).seconds * fps
    guard pos.isFinite && abs(pos)<Double(Int32.max) else {bad+=1;return}
    let i=Int(pos.rounded())
    if abs(pos-Double(i)) > 0.1 || i<0 || i>=frames || !indices.insert(i).inserted { bad+=1 }
}
let seconds=Double(frames)/fps
var report:[String:Any]=["frames":indices.count,"width":Int(video.naturalSize.width),"height":Int(video.naturalSize.height),
    "videoDuration":video.timeRange.duration.seconds,"invalidPTS":bad,"expectedSeconds":seconds]
var ok=indices.count==frames && bad==0 && abs(video.timeRange.duration.seconds-seconds)<1/fps && Int(video.naturalSize.width)==width && Int(video.naturalSize.height)==height
let cuts=args.dropFirst(6).contains("cuts")
if cuts || args.dropFirst(6).contains("audio") {
    // Сверяем границы запланированных пауз исходника, включая обрезку на склейке.
    let length=cuts ? 4.32 : 20.0
    var expected:[Double]=[]
    var lastEnd = -1.0
    for j in 0..<Int(ceil(seconds/length)) {
        let start=Double(j)*length
        let offset=cuts ? Double(j%7) : 0
        for n in 0..<10 {
            let period=Double(n)*3.1-offset
            let a=start+max(0,period+2.78)
            let b=min(seconds,start+min(length,period+3.1))
            if b-a>0.05 {
                if a-lastEnd>0.001 {expected.append(a)}
                lastEnd=b
            }
        }
    }
    guard let audio=asset.tracks(withMediaType:.audio).first else {fail("Нет звука")}
    var silent=0, longest=0, samples=0, unexpected=0, pauses=0
    var prev=0.0, gap=0.0
    let format:[String:Any]=[AVFormatIDKey:kAudioFormatLinearPCM,AVLinearPCMIsFloatKey:true,AVLinearPCMBitDepthKey:32,AVLinearPCMIsNonInterleaved:false]
    try scan(audio,format){sample in
        let n=CMSampleBufferGetNumSamples(sample)
        if n==0 {return}
        let pts=CMSampleBufferGetOutputPresentationTimeStamp(sample).seconds
        gap=max(gap,abs(pts-prev))
        prev=pts+Double(n)/48000
        guard let buf=CMSampleBufferGetDataBuffer(sample) else {fail("Нет PCM")}
        var ptr: UnsafeMutablePointer<Int8>?
        var count=0
        guard CMBlockBufferGetDataPointer(buf,atOffset:0,lengthAtOffsetOut:&count,totalLengthOut:nil,dataPointerOut:&ptr)==0,let ptr,count>=n*8 else {fail("Неполный блок PCM")}
        let values=UnsafeRawPointer(ptr).assumingMemoryBound(to:Float.self)
        for i in 0..<n {
            if abs(values[i*2])<0.0001 && abs(values[i*2+1])<0.0001 {
                silent+=1
                longest=max(longest,silent)
                if silent==2400 {
                    let second=Double(samples+i-2399)/48000
                    if pauses>=expected.count || abs(second-expected[pauses])>0.025 {unexpected+=1}
                    pauses+=1
                }
            } else {silent=0}
        }
        samples+=n
    }
    let duration=audio.timeRange.duration.seconds
    report["audioDuration"]=duration
    report["samplesPerChannel"]=samples
    let expectedPauses=expected.count
    report["expectedPauses"]=expectedPauses
    report["pauses"]=pauses
    report["unexpectedPauses"]=unexpected
    report["longestQuietSamples"]=longest
    report["maxAudioGapSeconds"]=gap
    report["trackEndDifference"]=abs(audio.timeRange.end.seconds-video.timeRange.end.seconds)
    ok = ok && gap<0.025 && longest<(cuts ? 32000 : 16800) && unexpected==0 && pauses==expectedPauses && abs(duration-seconds)<0.025 && abs(Double(samples)/48000-seconds)<0.025
}
report["ok"]=ok
print(String(decoding:try JSONSerialization.data(withJSONObject:report,options:[.prettyPrinted,.sortedKeys]),as:UTF8.self))
exit(ok ? 0 : 1)
