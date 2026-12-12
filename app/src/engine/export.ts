// Экспорт (рендер) проекта в файл.
// Видео кодируется через WebCodecs: на macOS H.264/HEVC идут в аппаратный VideoToolbox (Media Engine),
// упаковка в контейнер — mediabunny. Кадры исходников декодируются последовательно (без seek на каждый кадр).
// Аудио микшируется офлайн (OfflineAudioContext) с огибающими, фейдами, панорамой, mute/solo.

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  MovOutputFormat,
  Output,
  StreamTarget,
  UrlSource,
  VideoSampleSink,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type VideoSample,
} from 'mediabunny'
import { envAt, hasMask, IDENTITY, isIdentity, motionAt } from '@/lib/automation'
import { nativeOps, type NativeOp } from '@/lib/pixelfx'
import { fxListAt, hasFxKeys } from '@/lib/fxkeys'
import { karaokeAt, titleAnimProgress } from '@/lib/titles'
import { ensureLut, missingLuts } from '@/lib/curves'
import { gradeFilePath, prepareGradeFiles } from '@/lib/grade'
import { effectiveFades, fadeProgress } from '@/lib/fades'
import { flatDoc } from '@/lib/flatten'
import { buildChain, chainLatency, effectTail, ensureWorklet } from '@/lib/audiofx'
import { rateOf, mediaById, projectEnd, speedAt, srcSpan, srcTime, useEditor } from '@/store/editor'
import type { Doc, Motion, ProjectSettings, TLEvent, Track } from '@/store/types'
import { player, type FrameSource } from './player'

export type ExportPreset = 'jurascodec' | 'h264' | 'hevc' | 'prores' | 'proreshq' | 'av1' | 'vp9'
export type ExportQuality = 'low' | 'medium' | 'high' | 'very-high'

export interface ExportOptions {
  preset: ExportPreset
  quality: ExportQuality
  scale: number // 1, 0.5…
  range: { start: number; end: number }
  audio: boolean
  onProgress: (p: number, frame: number, total: number) => void
  signal: AbortSignal
  /** умный рендер jurasCodec: куски без обработки — прямо из исходника (по умолчанию включён) */
  direct?: boolean
  /** HDR 10 бит (только HEVC/jurasCodec): HDR-исходники без обработки идут в файл как есть */
  hdr?: 'hlg' | 'pq'
  /** Явный документ и настройки проекта (например, рендер Студии Shorts без подмены основного проекта) */
  doc?: Doc
  project?: ProjectSettings
}

/** native — кодек нативного кодировщика (jcenc): запись сразу в файл, минуя движок окна. */
export const PRESETS: Record<ExportPreset, { label: string; codec: 'avc' | 'hevc' | 'av1' | 'vp9'; ext: string; hw: boolean; native?: string; rateMode?: 'quality' | 'bitrate' }> = {
  jurascodec: { label: 'MP4 — jurasCodec (бета): максимальное качество и скорость', codec: 'hevc', ext: 'mp4', hw: true, native: 'hevc' },
  prores: { label: 'MOV — Apple ProRes 422 (монтаж, обмен с другими программами)', codec: 'hevc', ext: 'mov', hw: true, native: 'prores' },
  proreshq: { label: 'MOV — Apple ProRes 422 HQ (мастер-копия)', codec: 'hevc', ext: 'mov', hw: true, native: 'prores-hq' },
  // H.264 и HEVC тоже идут через нативный кодировщик: умный рендер и запись прямо в файл
  h264: { label: 'MP4 — H.264 (максимальная совместимость)', codec: 'avc', ext: 'mp4', hw: true, native: 'h264' },
  hevc: { label: 'MP4 — HEVC / H.265 под заданный размер файла (фиксированный битрейт)', codec: 'hevc', ext: 'mp4', hw: true, native: 'hevc', rateMode: 'bitrate' },
  av1: { label: 'MP4 — AV1 (максимальное сжатие)', codec: 'av1', ext: 'mp4', hw: false },
  vp9: { label: 'WebM — VP9 + Opus (веб)', codec: 'vp9', ext: 'webm', hw: false },
}

// Бит на пиксель кадра для H.264; остальные кодеки эффективнее (коэффициенты ниже).
// 1080p30: низкое ≈ 4,4, среднее ≈ 7,5, высокое ≈ 12, очень высокое ≈ 20 Мбит/с; 4K — вчетверо больше.
const BPP: Record<ExportQuality, number> = { low: 0.07, medium: 0.12, high: 0.2, 'very-high': 0.32 }
const CODEC_EFFICIENCY: Record<ExportPreset, number> = { jurascodec: 0.65, h264: 1, hevc: 0.65, prores: 1, proreshq: 1, av1: 0.55, vp9: 0.7 }

/** Битрейт видео, бит/с. */
export function videoBitrate(preset: ExportPreset, quality: ExportQuality, w: number, h: number, fps: number) {
  return Math.round(Math.min(150e6, Math.max(1e6, BPP[quality] * CODEC_EFFICIENCY[preset] * w * h * fps)))
}

export const AUDIO_BITRATE = { aac: 256_000, opus: 192_000 }

export async function supportedPresets(): Promise<Record<ExportPreset, boolean>> {
  // jurasCodec кодирует нативно (VideoToolbox), остальные — через WebCodecs движка окна
  const { width, height } = useEditor.getState().project
  const out = {} as Record<ExportPreset, boolean>
  for (const [k, p] of Object.entries(PRESETS)) if (!p.native) out[k as ExportPreset] = await canEncodeVideo(p.codec, { width, height }).catch(() => false)
  for (const [k, p] of Object.entries(PRESETS)) if (p.native) out[k as ExportPreset] = true
  return out
}

/** Чётные размеры кадра — требование большинства кодеров. */
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

/** H.264 High Profile с уровнем по размеру кадра (по умолчанию WebKit выбирает Baseline — хуже качество). */
function avcHighCodec(w: number, h: number, fps: number) {
  const mbps = (Math.ceil(w / 16) * Math.ceil(h / 16)) * fps // макроблоков в секунду
  const level = mbps <= 245_760 ? '28' : mbps <= 522_240 ? '2a' : mbps <= 983_040 ? '33' : mbps <= 2_073_600 ? '34' : '3c'
  return 'avc1.6400' + level
}

// ---------------------------------------------------------------- последовательный декод кадров

class EventFrames {
  private iter: AsyncGenerator<VideoSample, void, unknown> | null = null
  private cur: VideoSample | null = null
  private next: VideoSample | null = null
  private done = false
  private input: Input | null = null
  private rot: OffscreenCanvas | null = null

  private e: TLEvent
  private proxy: boolean
  constructor(e: TLEvent, proxy = false) {
    this.e = e
    this.proxy = proxy
  }

  async open() {
    const m = mediaById(this.e.mediaId)
    if (!m?.url) return
    // кэш превью читает прокси (быстрее), рендер — всегда оригинал
    const url = this.proxy && m.proxyUrl ? m.proxyUrl : m.url
    // файл с диска читается по частям (запросы диапазонов), а не целиком в память;
    // при сбое — ещё одна попытка, затем чтение файла целиком, чтобы клип не пропал из кадра молча
    let track = null
    for (let attempt = 0; attempt < 3 && !track; attempt++) {
      try {
        const source = m.path && attempt < 2 ? new UrlSource(url) : new BlobSource(await (await fetch(url)).blob())
        this.input = new Input({ source, formats: ALL_FORMATS })
        track = await this.input.getPrimaryVideoTrack()
      } catch (e) {
        if (attempt === 2) throw e
      }
    }
    if (!track) throw new Error(`видео «${m.name}» не читается`)
    const sink = new VideoSampleSink(track)
    // реверс читается произвольным доступом (кадры идут от конца к началу), остальное — подряд
    if (this.e.reverse) this.sink = sink
    else this.iter = sink.samples(this.e.offset, this.e.offset + srcSpan(this.e) + 1)
  }
  private sink: VideoSampleSink | null = null

  /** Кадр исходника для момента источника ts (последний кадр с timestamp ≤ ts). */
  async frameAt(ts: number): Promise<FrameSource | null> {
    if (this.sink) {
      const smp = await this.sink.getSample(ts)
      if (smp) {
        this.cur?.close()
        this.cur = smp
      }
      return this.cur ? this.frameOf(this.cur) : null
    }
    if (!this.iter) return null
    if (!this.cur && !this.done) this.cur = await this.pull()
    if (!this.next && !this.done) this.next = await this.pull()
    while (this.next && this.next.timestamp <= ts + 1e-4) {
      this.cur?.close()
      this.cur = this.next
      this.next = this.done ? null : await this.pull()
    }
    if (!this.cur) return null
    return this.frameOf(this.cur)
  }

  private frameOf(c: VideoSample): FrameSource {
    if (c.rotation || c.flip) {
      // кадр с поворотом (видео с телефона): toCanvasImageSource отдаёт его без поворота — разворачиваем сами
      if (!this.rot || this.rot.width !== c.displayWidth || this.rot.height !== c.displayHeight)
        this.rot = new OffscreenCanvas(c.displayWidth, c.displayHeight)
      const g = this.rot.getContext('2d')!
      c.draw(g, 0, 0, c.displayWidth, c.displayHeight)
      return { src: this.rot, w: c.displayWidth, h: c.displayHeight }
    }
    return { src: c.toCanvasImageSource(), w: c.displayWidth, h: c.displayHeight }
  }

  private async pull() {
    const r = await this.iter!.next()
    if (r.done) {
      this.done = true
      return null
    }
    return r.value
  }

  close() {
    this.cur?.close()
    this.next?.close()
    void this.iter?.return?.()
    this.input?.dispose?.()
  }
}

// ---------------------------------------------------------------- аудиомикс

/**
 * Сведение звука окнами по win секунд (с захлёстом 2 с для хвостов эффектов): onWindow получает стерео-кусок
 * следующих секунд. В памяти — не больше одного окна, сколько бы длился проект.
 */
export async function mixAudioWindows(
  start: number,
  end: number,
  sampleRate: number,
  signal: AbortSignal,
  onWindow: (L: Float32Array, R: Float32Array) => Promise<void> | void,
  win = 30,
) {
  const pre = prerollSeconds()
  for (let ws = start; ws < end - 1e-6; ws += win) {
    const we = Math.min(end, ws + win)
    const from = Math.max(start, ws - pre)
    const buf = await mixAudio(from, we, sampleRate, signal)
    const off = Math.round((ws - from) * sampleRate)
    const n = Math.round((we - ws) * sampleRate)
    const L = buf ? buf.getChannelData(0).slice(off, off + n) : new Float32Array(n)
    const R = buf ? buf.getChannelData(Math.min(1, buf.numberOfChannels - 1)).slice(off, off + n) : new Float32Array(n)
    await onWindow(L, R)
  }
}

/** Захлёст окна сведения, с: не меньше 2 с и не меньше самого длинного хвоста эффектов дорожек. */
function prerollSeconds(rawDoc: Doc = useEditor.getState().doc) {
  const doc = flatDoc(rawDoc)
  return Math.max(2, ...doc.tracks.filter((t) => t.kind === 'audio').map((t) => effectTail(t.afx) + 0.5), ...(doc.buses ?? []).map((b) => effectTail(b.afx) + 0.5))
}

function pcmToBuffer(ctx: BaseAudioContext, pcm: Float32Array, rate: number): AudioBuffer | null {
  const n = Math.floor(pcm.length / 2)
  if (n <= 0) return null
  const buf = ctx.createBuffer(2, n, rate)
  const L = buf.getChannelData(0)
  const R = buf.getChannelData(1)
  for (let i = 0; i < n; i++) {
    L[i] = pcm[2 * i]
    R[i] = pcm[2 * i + 1]
  }
  return buf
}

/** Кусок звука файла через нативный декодер: PCM стерео нужной частоты. null — звука нет или файл не читается. */
async function nativeAudio(ctx: BaseAudioContext, path: string, from: number, dur: number, rate: number): Promise<AudioBuffer | null> {
  const { invoke } = await import('@tauri-apps/api/core')
  const raw = await invoke<ArrayBuffer>('jc_audio', { path, from: Math.max(0, from), dur, rate }).catch(() => null)
  if (!raw || raw.byteLength < 8) return null
  return pcmToBuffer(ctx, new Float32Array(raw), rate)
}

/** Пакетное декодирование всех кусков окна одним вызовом jcenc (при сотнях нарезок в разы быстрее). */
async function nativeAudioBatch(
  ctx: BaseAudioContext,
  items: { path: string; from: number; dur: number; rate: number }[],
): Promise<(AudioBuffer | null)[] | null> {
  if (!items.length) return []
  const { invoke } = await import('@tauri-apps/api/core')
  const raw = await invoke<ArrayBuffer>('jc_audio_batch', { items }).catch(() => null)
  if (!raw) return null
  const view = new DataView(raw)
  const out: (AudioBuffer | null)[] = []
  let off = 0
  for (const it of items) {
    if (off + 4 > raw.byteLength) return null
    const len = view.getUint32(off, true)
    off += 4
    if (off + len > raw.byteLength) return null
    if (len >= 8) {
      // копируем, если смещение не кратно 4 (после 4-байтового заголовка всегда кратно, если len кратен 4)
      const pcm = off % 4 === 0 && len % 4 === 0 ? new Float32Array(raw, off, len / 4) : new Float32Array(raw.slice(off, off + len))
      out.push(pcmToBuffer(ctx, pcm, it.rate))
    } else out.push(null)
    off += len
  }
  return out
}

export async function mixAudio(start: number, end: number, sampleRate: number, signal: AbortSignal, rawDoc?: Doc): Promise<AudioBuffer | null> {
  const s = useEditor.getState()
  const doc = flatDoc(rawDoc ?? s.doc)
  const length = Math.ceil((end - start) * sampleRate)
  if (length <= 0) return null
  // шумоподавление задерживает звук на 1024 отсчёта: все дорожки выравниваются по самой «долгой», а результат сдвигается назад
  const busOf = (tr: Track) => (tr.busId ? doc.buses?.find((x) => x.id === tr.busId) : undefined)
  const pathLat = (tr: Track) => chainLatency(tr.afx) + chainLatency(busOf(tr)?.afx)
  const maxLat = Math.max(0, ...doc.tracks.filter((t) => t.kind === 'audio').map(pathLat))
  const ctx = new OfflineAudioContext(2, length + maxLat, sampleRate)
  await ensureWorklet(ctx)
  const master = ctx.createGain()
  master.gain.value = s.masterMute ? 0 : s.masterLevel
  master.connect(ctx.destination)
  const solo = doc.tracks.some((t) => t.kind === 'audio' && t.solo)
  const cache = new Map<string, AudioBuffer | null>()
  let any = false
  const busNodes = new Map<string, AudioNode>()

  // собираем все нужные куски файлов с диска и декодируем их одним пакетным вызовом jcenc
  const diskReq: { id: string; path: string; from: number; dur: number; rate: number }[] = []
  for (const tr of doc.tracks) {
    if (tr.kind !== 'audio' || tr.mute || (solo && !tr.solo)) continue
    for (const e of doc.events) {
      if (e.trackId !== tr.id || e.mute) continue
      const a = Math.max(e.start, start)
      const b = Math.min(e.start + e.length, end)
      if (b <= a) continue
      const m = mediaById(e.mediaId)
      if (!m?.url || !m.path) continue
      const s0 = srcTime(e, a - e.start)
      const s1 = srcTime(e, b - e.start)
      diskReq.push({ id: e.id, path: m.path, from: Math.max(0, Math.min(s0, s1)), dur: Math.abs(s1 - s0) + 0.05, rate: sampleRate })
    }
  }
  const diskBufs = new Map<string, AudioBuffer | null>()
  if (diskReq.length > 1) {
    if (signal.aborted) throw new DOMException('Отменено', 'AbortError')
    const batch = await nativeAudioBatch(ctx, diskReq)
    if (batch) diskReq.forEach((r, i) => diskBufs.set(r.id, batch[i]))
  }

  for (const tr of doc.tracks) {
    if (tr.kind !== 'audio' || tr.mute || (solo && !tr.solo)) continue
    const evs = doc.events.filter((e) => e.trackId === tr.id)
    // шина дорожки с её эффектами — так же, как в превью
    const chain0 = buildChain(ctx, tr.afx)
    // выравнивание задержки: дорожки без шумоподавления (или с меньшим числом) ждут остальных
    const lag = maxLat - pathLat(tr)
    let chainOut: AudioNode = chain0.output
    if (lag > 0) {
      const d = ctx.createDelay(1)
      d.delayTime.value = lag / sampleRate
      chain0.output.connect(d)
      chainOut = d
    }
    const chain = { input: chain0.input, output: chainOut }
    // выход дорожки — в её шину микшера (эффекты и уровень шины) или в мастер
    const busDef = tr.busId ? doc.buses?.find((x) => x.id === tr.busId) : undefined
    if (busDef) {
      let bn = busNodes.get(busDef.id)
      if (!bn) {
        const bc = buildChain(ctx, busDef.afx)
        const g = ctx.createGain()
        g.gain.value = busDef.mute ? 0 : busDef.level
        bc.output.connect(g).connect(master)
        bn = bc.input
        busNodes.set(busDef.id, bn)
      }
      chain.output.connect(bn)
    } else chain.output.connect(master)
    for (const e of evs) {
      if (signal.aborted) throw new DOMException('Отменено', 'AbortError')
      if (e.mute) continue
      const a = Math.max(e.start, start)
      const b = Math.min(e.start + e.length, end)
      if (b <= a) continue
      const m = mediaById(e.mediaId)
      if (!m?.url) continue
      // кусок исходника для [a, b): с учётом кривой скорости и реверса (тогда он читается и разворачивается)
      const s0 = srcTime(e, a - e.start)
      const s1 = srcTime(e, b - e.start)
      const from = Math.min(s0, s1)
      const dur = Math.abs(s1 - s0)
      let buf: AudioBuffer | null
      let bufOffset = from
      if (m.path) {
        // файл с диска: уже декодирован пакетно выше, иначе — одиночный вызов нативного декодера
        buf = diskBufs.has(e.id) ? (diskBufs.get(e.id) ?? null) : await nativeAudio(ctx, m.path, from, dur + 0.05, sampleRate)
        bufOffset = 0
      } else {
        if (!cache.has(m.id)) {
          try {
            cache.set(m.id, await ctx.decodeAudioData(await (await fetch(m.url)).arrayBuffer()))
          } catch {
            cache.set(m.id, null)
          }
        }
        buf = cache.get(m.id) ?? null
      }
      if (!buf) continue
      if (e.reverse) {
        // обратное воспроизведение: нужный кусок копируется и разворачивается
        const i0 = Math.round(bufOffset * buf.sampleRate)
        const n = Math.max(1, Math.min(buf.length - i0, Math.round((dur + 0.05) * buf.sampleRate)))
        const rb = ctx.createBuffer(buf.numberOfChannels, n, buf.sampleRate)
        for (let c = 0; c < buf.numberOfChannels; c++) {
          const part = buf.getChannelData(c).slice(i0, i0 + n).reverse()
          // конец куска (с запасом 0,05 с) теперь в начале — сдвигаем, чтобы звук начинался с нужного места
          rb.copyToChannel(part, c)
        }
        buf = rb
        // фактический запас, попавший в конец исходника (может быть меньше 0,05 с у самого края файла)
        bufOffset = Math.max(0, n / buf.sampleRate - dur)
      }
      any = true
      const src = ctx.createBufferSource()
      src.buffer = buf
      const gain = ctx.createGain()
      const pan = ctx.createStereoPanner()
      src.connect(gain).connect(pan).connect(chain.input)

      // автоматизация с шагом 10 мс: громкость дорожки × огибающая × событие × фейды
      const fades = effectiveFades(e, evs, s.autoCrossfade)
      const steps = Math.max(2, Math.ceil((b - a) * 100))
      const g = new Float32Array(steps)
      const p = new Float32Array(steps)
      for (let i = 0; i < steps; i++) {
        const t = a + ((b - a) * i) / (steps - 1)
        const [f] = fadeProgress(e, fades, t)
        g[i] = tr.level * envAt(tr.levelEnv, t, 1) * e.level * Math.sin((f * Math.PI) / 2)
        p[i] = Math.max(-1, Math.min(1, envAt(tr.panEnv, t, tr.pan)))
      }
      gain.gain.setValueCurveAtTime(g, a - start, b - a)
      pan.pan.setValueCurveAtTime(p, a - start, b - a)
      // скорость события: исходник читается быстрее/медленнее (высота тона меняется, как у плёнки)
      if (e.speedEnv?.length) {
        // кривая скорости: скорость чтения меняется во времени (шаг 10 мс)
        const sp = new Float32Array(steps)
        for (let i = 0; i < steps; i++) sp[i] = rateOf(e) * speedAt(e, a + ((b - a) * i) / (steps - 1) - e.start)
        src.playbackRate.setValueCurveAtTime(sp, a - start, b - a)
        src.start(a - start, bufOffset)
        src.stop(b - start)
      } else {
        src.playbackRate.value = rateOf(e)
        src.start(a - start, bufOffset, dur)
      }
    }
  }
  if (!any) return null
  const out = await ctx.startRendering()
  if (!maxLat) return out
  // убрать задержку обработки: результат начинается на maxLat отсчётов позже
  const res = new AudioBuffer({ numberOfChannels: out.numberOfChannels, length, sampleRate })
  for (let c = 0; c < out.numberOfChannels; c++) res.copyToChannel(out.getChannelData(c).subarray(maxLat, maxLat + length), c)
  return res
}

// ---------------------------------------------------------------- экспорт

/** Рендер через движок окна (VP9, WebM): файл пишется частями прямо на диск, звук сводится окнами. Возвращает размер. */
export async function exportProject(o: ExportOptions, outPath: string): Promise<number> {
  const s = useEditor.getState()
  const rawDoc = o.doc ?? s.doc
  const project = o.project ?? s.project
  await checkLuts(rawDoc)
  const preset = PRESETS[o.preset]
  const W = even(project.width * o.scale)
  const H = even(project.height * o.scale)
  const fps = project.fps
  const { start, end } = o.range
  const total = Math.max(1, Math.round((end - start) * fps))

  const format = preset.ext === 'webm' ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: false })
  const { invoke } = await import('@tauri-apps/api/core')
  let size = 0
  let first = true
  const writable = new WritableStream<{ type: 'write'; data: Uint8Array; position: number }>({
    async write(chunk) {
      const headers: Record<string, string> = { 'x-path': encodeURIComponent(outPath), 'x-offset': String(chunk.position) }
      if (first) headers['x-truncate'] = '1'
      first = false
      await invoke('file_write_at', chunk.data, { headers })
      size = Math.max(size, chunk.position + chunk.data.byteLength)
    },
  })
  const output = new Output({ format, target: new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 }) })

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const video = new CanvasSource(canvas, {
    codec: preset.codec,
    bitrate: videoBitrate(o.preset, o.quality, W, H, fps),
    bitrateMode: 'variable',
    latencyMode: 'quality',
    keyFrameInterval: 2,
    hardwareAcceleration: preset.hw ? 'prefer-hardware' : 'no-preference',
    ...(preset.codec === 'avc' ? { fullCodecString: avcHighCodec(W, H, fps) } : {}),
  })
  output.addVideoTrack(video, { frameRate: fps })

  // звук — окнами по 30 с вперемешку с кадрами: в памяти не больше одного окна
  let audio: AudioBufferSource | null = null
  const flatNow = flatDoc(rawDoc)
  const audible = flatNow.events.some((e) => e.kind === 'audio' && !e.mute && !!e.mediaId && e.start < end && e.start + e.length > start)
  if (o.audio && audible) {
    const codec = preset.ext === 'webm' ? 'opus' : (await canEncodeAudio('aac')) ? 'aac' : 'opus'
    audio = new AudioBufferSource({ codec, bitrate: AUDIO_BITRATE[codec] })
    output.addAudioTrack(audio)
  }
  const AWIN = 30
  let audioUntil = start
  const feedAudio = async (t: number) => {
    while (audio && audioUntil < Math.min(end, t + 1)) {
      const we = Math.min(end, audioUntil + AWIN)
      const from = Math.max(start, audioUntil - prerollSeconds(rawDoc))
      const buf = await mixAudio(from, we, project.sampleRate, o.signal, rawDoc)
      const off = Math.round((audioUntil - from) * project.sampleRate)
      const n = Math.round((we - audioUntil) * project.sampleRate)
      const part = new AudioBuffer({ numberOfChannels: 2, length: Math.max(1, n), sampleRate: project.sampleRate })
      if (buf) for (let c = 0; c < 2; c++) part.copyToChannel(buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)).subarray(off, off + n), c)
      await audio.add(part)
      audioUntil = we
    }
  }

  await output.start()
  const frames = await openFrameSources(start, end, false, undefined, rawDoc)

  try {
    for (let i = 0; i < total; i++) {
      if (o.signal.aborted) throw new DOMException('Отменено', 'AbortError')
      await feedAudio(start + i / fps)
      await renderFrame(canvas, frames, start + i / fps, W, H, { doc: rawDoc, project })
      await video.add(i / fps, 1 / fps)
      if (i % 5 === 0) o.onProgress(i / total, i, total)
    }
    await feedAudio(end)
    await output.finalize()
  } catch (err) {
    await output.cancel().catch(() => {})
    // недописанный файл не оставляем
    await invoke('remove_render_file', { path: outPath }).catch(() => {})
    throw err
  } finally {
    for (const f of frames.values()) f.close()
  }
  o.onProgress(1, total, total)
  return size
}

/** Декодеры кадров для видеособытий диапазона (последовательное чтение исходников). */
export async function openFrameSources(start: number, end: number, proxy = false, need?: Set<string>, rawDoc: Doc = useEditor.getState().doc) {
  const frames = new Map<string, EventFrames>()
  for (const e of flatDoc(rawDoc).events) {
    if (need && !need.has(e.id)) continue
    const m = mediaById(e.mediaId)
    if (e.kind !== 'video' || m?.kind !== 'video' || e.start >= end || e.start + e.length <= start) continue
    const f = new EventFrames(e, proxy)
    try {
      await f.open()
      frames.set(e.id, f)
    } catch (err) {
      f.close()
      // лучше остановить рендер с понятной ошибкой, чем молча выпустить ролик без клипа
      for (const g of frames.values()) g.close()
      throw err
    }
  }
  return frames
}

/** Отрисовать кадр таймлайна в момент t в canvas размера W×H. */
export async function renderFrame(
  canvas: HTMLCanvasElement,
  frames: Map<string, EventFrames>,
  t: number,
  W: number,
  H: number,
  extra: { transparent?: boolean; skip?: Set<string>; doc?: Doc; project?: ProjectSettings } = {},
) {
  const events = flatDoc(extra.doc ?? useEditor.getState().doc).events
  // LUT и фото в кадре должны быть загружены до рисования
  for (const e of events)
    if (t >= e.start && t < e.start + e.length) for (const f of e.fx) if (f.type === 'lut' && f.params?.file) await ensureLut(String(f.params.file))
  for (const e of events)
    if (e.kind === 'video' && t >= e.start && t < e.start + e.length && mediaById(e.mediaId)?.kind === 'image') await player.ensureImage(e.mediaId!)
  const sources = new Map<string, FrameSource>()
  for (const [id, f] of frames) {
    const e = events.find((x) => x.id === id)!
    if (t < e.start || t >= e.start + e.length) continue
    const fr = await f.frameAt(srcTime(e, t - e.start))
    if (fr) sources.set(id, fr)
  }
  player.render(canvas, { time: t, sources, size: { w: W, h: H }, ...extra })
}

// ---------------------------------------------------------------- jurasCodec (бета)

/**
 * Качество jurasCodec → параметр постоянного качества VideoToolbox (0..1). Подобрано замерами PSNR на сложном
 * 1080p: 0,8 ≈ 39,3 дБ при 8 Мбит/с, 0,85 ≈ 39,7 дБ при 10,7 Мбит/с (H.264 High: 39,15 дБ при 11,7 Мбит/с).
 */
const JC_QUALITY: Record<ExportQuality, number> = { low: 0.7, medium: 0.8, high: 0.85, 'very-high': 0.9 }
/**
 * jurasCodec: опорный кадр раз в 5 с и шкала качества на 0,01 выше. Замер на стенде (1080p, сложная сцена):
 * «Высокое» — 6,06 Мбит/с и 47,0 дБ против 6,52 Мбит/с и 46,3 дБ при прежних настройках (меньше и лучше).
 */
const JC_GOP = 5
// «Очень высокое» у jurasCodec — 0,88: выше аппаратный кодер резко раздувает файл (0,91 — 40 Мбит/с против 9,7 при 0,88 ради +2 дБ)
const JC_SCALE: Record<ExportQuality, number> = { low: 0.71, medium: 0.81, high: 0.86, 'very-high': 0.88 }
const jcQuality = (preset: ExportPreset, q: ExportQuality) => (preset === 'jurascodec' ? JC_SCALE[q] : JC_QUALITY[q])

/** Кадровая частота как дробь: 29,97 → 30000/1001, 23,976 → 24000/1001. */
function fpsFraction(fps: number): [number, number] {
  const r = Math.round(fps)
  return Math.abs(fps - r) < 1e-3 ? [r, 1] : [r * 1000, 1001]
}

/**
 * jurasCodec: кадры рендерятся в окне и передаются в нативный кодировщик (VideoToolbox, Media Engine):
 * аппаратный HEVC в режиме постоянного качества с потолком битрейта, ключевые кадры на склейках,
 * B-кадры, цвет BT.709, звук AAC 256 кбит/с, MP4 с быстрым стартом. Запись сразу в файл outPath.
 */
/** Источник нижнего слоя куска: файл, время, обработка (эффекты — на весь кусок; остальное — по кадрам). */
interface DirectLayer {
  id: string
  path: string
  start: number
  rate: number
  ops: NativeOp[]
  alpha: number[]
  xf: number[][]
  crop: number[][]
  plain: boolean[] // кадр ложится в проект без движения, обрезки, поворота и вписывания — достаточно масштабирования
  hdr: boolean
  image: boolean
  mask: number[][] // маска Pan/Crop по кадрам ([0] — нет)
  clip: number[][] // переход «шторка»/«диафрагма» по кадрам ([0] — нет)
}

/** Кусок прямого пути: кадры [first, first+frames); слои снизу (1 или 2 — кроссфейд); overlay — ключ слоя поверх. */
interface DirectSeg {
  first: number
  frames: number
  key: string
  layers: DirectLayer[]
  overlay: string | null
  /** неизменный кадр без файлов (заставка на фоне, титры на чёрном, пустота): рисуется один раз */
  still?: boolean
}

interface Probe {
  w: number
  h: number
  T: DOMMatrix // поворот кадра файла (видео с телефона) → изображение, как его показывают
  dw: number
  dh: number
  hdr: boolean // HDR-исходник: кодировщик читает его уже переведённым в SDR и повёрнутым
  image?: boolean // фото: кодировщик читает его сам (с поворотом EXIF), один кадр на весь кусок
}

/**
 * Умный рендер: какие кадры можно отдать кодировщику прямо из исходников. Нижняя дорожка кадра — одно видео из файла
 * или два (кроссфейд); кодировщик сам повторяет их обработку: эффекты, цветокоррекцию, Pan/Crop, обрезку, поворот кадра
 * с телефона, фейды и прозрачность. Всё, что выше (титры, логотипы, картинки, видео в обычном режиме наложения), рисуется
 * отдельным прозрачным слоем; неизменный слой (статичный титр) рисуется один раз на кусок.
 */
export async function planDirect(
  start: number,
  total: number,
  fps: number,
  W: number,
  H: number,
  rawDoc?: Doc,
  proj?: ProjectSettings,
): Promise<{ segs: DirectSeg[]; slowIds: Set<string> }> {
  const { invoke } = await import('@tauri-apps/api/core')
  const s = useEditor.getState()
  const project = proj ?? s.project
  const doc = flatDoc(rawDoc ?? s.doc)
  const vtracks = doc.tracks.filter((t) => t.kind === 'video')
  const solo = vtracks.some((t) => t.solo)
  const live = vtracks.filter((t) => !t.mute && (!solo || t.solo))
  const trackOf = new Map(live.map((t) => [t.id, t]))
  const order = new Map(live.map((t, i) => [t.id, i])) // 0 — верхняя дорожка
  const vevents = doc.events.filter((e) => e.kind === 'video' && !e.mute && trackOf.has(e.trackId))
  const byTrack = new Map<string, TLEvent[]>()
  for (const e of doc.events) byTrack.set(e.trackId, [...(byTrack.get(e.trackId) ?? []), e])
  const probes = new Map<string, Probe | null>()
  /** Размер и поворот кадра исходника, если он годится для прямого пути (не HDR). */
  const probe = async (mediaId: string) => {
    if (probes.has(mediaId)) return probes.get(mediaId)!
    const m = mediaById(mediaId)
    let ok: Probe | null = null
    if (m?.kind === 'image' && m.path && m.status === 'ready' && m.width > 0) {
      // фото: размеры уже с учётом поворота EXIF (как его показывает окно)
      ok = { w: m.width, h: m.height, T: new DOMMatrix(), dw: m.width, dh: m.height, hdr: false, image: true }
    } else if (m?.kind === 'video' && m.path && m.status === 'ready') {
      const r = await invoke<[number, number, boolean, number[], boolean]>('jc_probe', { path: m.path }).catch(() => null)
      if (r && r[2] && r[0] > 0) {
        const [a, b, c, d, tx, ty] = r[3]
        const T = new DOMMatrix([a, b, c, d, tx, ty])
        // изображение после поворота: прямоугольник кадра, сдвинутый в начало координат
        const pts = [new DOMPoint(0, 0), new DOMPoint(r[0], 0), new DOMPoint(0, r[1]), new DOMPoint(r[0], r[1])].map((p) => p.matrixTransform(T))
        const minX = Math.min(...pts.map((p) => p.x))
        const minY = Math.min(...pts.map((p) => p.y))
        const N = new DOMMatrix().translate(-minX, -minY).multiply(T)
        const dw = Math.round(Math.max(...pts.map((p) => p.x)) - minX)
        const dh = Math.round(Math.max(...pts.map((p) => p.y)) - minY)
        // HDR читается через видеокомпозицию: кадр приходит уже повёрнутым и размера изображения
        ok = r[4] ? { w: dw, h: dh, T: new DOMMatrix(), dw, dh, hdr: true } : { w: r[0], h: r[1], T: N, dw, dh, hdr: false }
      }
    }
    probes.set(mediaId, ok)
    return ok
  }
  const opsCache = new Map<string, NativeOp[] | null>()
  /** Операции эффектов события в момент t: без ключей — одни на всё событие, с ключами — свои в каждом кадре. */
  const opsOf = (e: TLEvent, t = e.start) => {
    if (hasFxKeys(e.fx)) {
      // анимированный грейд — своя таблица в каждом кадре: такой клип собирается в окне
      if (e.fx.some((f) => f.type === 'grade')) return null
      return gradeFiles(nativeOps(fxListAt(e.fx, t - e.start), W / project.width))
    }
    if (!opsCache.has(e.id)) opsCache.set(e.id, e.fx.length ? gradeFiles(nativeOps(e.fx, W / project.width)) : [])
    return opsCache.get(e.id)!
  }
  /** Как кадр исходника ложится в кадр проекта: та же цепочка, что у drawContent (движение дорожки, Pan/Crop, вписывание, обрезка). */
  const placement = (tr: Track, pc: Motion, pr: Probe) => {
    const sw = pr.dw
    const sh = pr.dh
    const M = new DOMMatrix()
    for (const m of [tr.motion ?? IDENTITY, pc])
      if (!isIdentity(m))
        M.translateSelf(W / 2 + m.x * W, H / 2 + m.y * H).rotateSelf(m.rotation).scaleSelf(m.scale).translateSelf(-W / 2, -H / 2)
    const k = Math.min(W / sw, H / sh)
    const cl = pc.cropL ?? 0
    const ct = pc.cropT ?? 0
    const cw = Math.max(0.01, 1 - cl - (pc.cropR ?? 0))
    const ch = Math.max(0.01, 1 - ct - (pc.cropB ?? 0))
    const dx = (W - sw * k) / 2 + cl * sw * k
    const dy = (H - sh * k) / 2 + ct * sh * k
    // пиксели файла → повёрнутое изображение → кадр проекта
    const A = M.multiply(new DOMMatrix([k, 0, 0, k, dx - cl * sw * k, dy - ct * sh * k])).multiply(pr.T)
    const cropped = cl > 0 || ct > 0 || cw < 1 || ch < 1
    // обрезка задана в повёрнутом изображении — переводим её прямоугольник в пиксели файла
    const inv = pr.T.inverse()
    const q = [new DOMPoint(cl * sw, ct * sh), new DOMPoint((cl + cw) * sw, (ct + ch) * sh)].map((p) => p.matrixTransform(inv))
    const crop = [Math.min(q[0].x, q[1].x), Math.min(q[0].y, q[1].y), Math.abs(q[1].x - q[0].x), Math.abs(q[1].y - q[0].y)]
    // фото всегда проходит обработку: у него может быть прозрачность, а размер почти никогда не совпадает с кадром
    const plainFit = !pr.image && M.isIdentity && pr.T.isIdentity && !cropped && Math.abs(sw / sh - W / H) < 0.005
    // маска задана в кадре события и движется вместе с ним: передаём её фигуру и обратное движение
    let mask = [0]
    if (hasMask(pc)) {
      const I = M.inverse()
      mask = [
        pc.mask === 'ellipse' ? 2 : 1,
        pc.maskInvert ? 1 : 0,
        (pc.maskX ?? 0.5) * W,
        (pc.maskY ?? 0.5) * H,
        Math.max(0.5, ((pc.maskW ?? 0.6) * W) / 2),
        Math.max(0.5, ((pc.maskH ?? 0.6) * H) / 2),
        ((pc.maskFeather ?? 0) * Math.min(W, H)) / 2,
        I.a, I.b, I.c, I.d, I.e, I.f,
      ]
    }
    return { xf: [A.a, A.b, A.c, A.d, A.e, A.f], crop, plainFit, mask }
  }
  const fadeOf = (e: TLEvent, t: number) => fadeProgress(e, effectiveFades(e, byTrack.get(e.trackId) ?? [], s.autoCrossfade), t)
  /** Всё, от чего зависит картинка слоя поверх в момент t; совпадение ключей — слой можно не перерисовывать. */
  const layerKey = (e: TLEvent, t: number) => {
    const tr = trackOf.get(e.trackId)!
    const m = mediaById(e.mediaId)
    // анимированный титр меняется в начале и в конце — там слой перерисовывается каждый кадр
    const titleMoving = e.gen?.type === 'text' && (titleAnimProgress(e.gen, t - e.start, e.length) < 1 || karaokeAt(e.gen, t - e.start).pop > 0)
    // караоке: слой меняется при смене текущего слова
    const word = e.gen?.words?.length ? karaokeAt(e.gen, t - e.start).i : 0
    const moving = (m && m.kind === 'video') || e.gen?.type === 'noise' || titleMoving
    return JSON.stringify([e.id, fadeOf(e, t)[0].toFixed(4), motionAt(e.panCrop, t - e.start), tr.motion, tr.level * envAt(tr.levelEnv, t, 1), moving ? t.toFixed(4) : 0, hasFxKeys(e.fx) ? fxListAt(e.fx, t - e.start) : 0, word])
  }
  /** Нижний слой, если кодировщик может повторить его сам. */
  const asLayer = async (e: TLEvent, t: number) => {
    const tr = trackOf.get(e.trackId)!
    const m = mediaById(e.mediaId)
    const src = srcTime(e, t - e.start)
    const [p, ftype] = fadeOf(e, t)
    const pc = motionAt(e.panCrop, t - e.start)
    const ok =
      // реверс кодировщик не умеет (читает файл только вперёд) — такие кадры собираются обычным путём
      !e.gen && !e.reverse && (!tr.blend || tr.blend === 'normal') &&
      !!m && src < m.duration - 0.5 / fps && opsOf(e) !== null
    const pr = ok && e.mediaId ? await probe(e.mediaId) : null
    if (!pr) return null
    // фейд/затемнение — прозрачность; шторка/диафрагма — покрытие кадра
    const fade = p >= 1 || ftype === 'wipe' || ftype === 'iris' ? 1 : ftype === 'dip' ? Math.max(0, 2 * p - 1) : p
    const clip = p < 1 && (ftype === 'wipe' || ftype === 'iris') ? [ftype === 'wipe' ? 1 : 2, p] : [0]
    // эффекты с ключами меняются от кадра к кадру — кусок кодировщику не должен смешивать разные значения
    const ops = opsOf(e, t) ?? []
    // эффекты с ключами и кривая скорости меняются от кадра к кадру — каждый кадр отдельным куском
    const opsKey =
      (hasFxKeys(e.fx) ? JSON.stringify(fxListAt(e.fx, t - e.start).map((f) => [f.amount, f.params])) : '') + (e.speedEnv?.length ? `@${t.toFixed(4)}` : '')
    return { e, ops, opsKey, path: m!.path!, src: pr.image ? 0 : src, hdr: pr.hdr, image: !!pr.image, clip, alpha: tr.level * envAt(tr.levelEnv, t, 1) * e.level * fade, ...placement(tr, pc, pr) }
  }

  const segs: DirectSeg[] = []
  const slowIds = new Set<string>()
  let cur: DirectSeg | null = null
  for (let i = 0; i < total; i++) {
    const t = start + i / fps
    const vis = vevents.filter((e) => t >= e.start && t < e.start + e.length)
    let frame: { layers: NonNullable<Awaited<ReturnType<typeof asLayer>>>[]; overlay: string | null } | null = null
    if (vis.length) {
      // нижняя дорожка кадра: её события в том же порядке, в каком их рисует окно (кроссфейд — два события)
      const bottom = vis.reduce((a, e) => (order.get(e.trackId)! > order.get(a.trackId)! ? e : a)).trackId
      const lows = vis.filter((e) => e.trackId === bottom)
      const above = vis.filter((e) => e.trackId !== bottom).sort((a, b) => order.get(a.trackId)! - order.get(b.trackId)!)
      const normal = above.every((e) => !trackOf.get(e.trackId)!.blend || trackOf.get(e.trackId)!.blend === 'normal')
      if (lows.length <= 2 && normal) {
        const layers = await Promise.all(lows.map((e) => asLayer(e, t)))
        if (layers.every(Boolean)) frame = { layers: layers as NonNullable<(typeof layers)[number]>[], overlay: above.length ? above.map((e) => layerKey(e, t)).join('|') : null }
      }
      if (frame) for (const e of above) if (mediaById(e.mediaId)?.kind === 'video') slowIds.add(e.id)
    }
    // кадр без видео и фото из файлов (только генераторы, титры или пустота): неизменный — рисуется один раз
    const stillKey =
      !frame && vis.every((e) => !(mediaById(e.mediaId)?.kind === 'video'))
        ? 'still|' + vis.sort((a, b) => order.get(a.trackId)! - order.get(b.trackId)!).map((e) => layerKey(e, t)).join('|')
        : null
    if (stillKey) {
      if (cur && cur.still && cur.key === stillKey && cur.first + cur.frames === i) cur.frames++
      else {
        if (cur) segs.push(cur)
        cur = { first: i, frames: 1, key: stillKey, layers: [], overlay: null, still: true }
      }
      continue
    }
    const key = frame ? frame.layers.map((l) => l.e.id + l.opsKey).join('+') : ''
    const cont = frame && cur && !cur.still && cur.key === key && cur.first + cur.frames === i && cur.overlay === frame.overlay
    if (cont) cur!.frames++
    else {
      if (cur) segs.push(cur)
      cur = frame
        ? {
            first: i,
            frames: 1,
            key,
            overlay: frame.overlay,
            layers: frame.layers.map((l) => ({ id: l.e.id, path: l.path, start: l.src, rate: rateOf(l.e), ops: l.ops, alpha: [], xf: [], crop: [], plain: [], hdr: l.hdr, image: l.image, mask: [], clip: [] })),
          }
        : null
    }
    if (frame && cur)
      frame.layers.forEach((l, k) => {
        const L = cur!.layers[k]
        L.alpha.push(l.alpha)
        L.xf.push(l.xf)
        L.crop.push(l.crop)
        L.plain.push(l.plainFit)
        L.mask.push(l.mask)
        L.clip.push(l.clip)
      })
    if (!frame) for (const e of vis) slowIds.add(e.id)
  }
  if (cur) segs.push(cur)
  // нижнее видео, которое прямым путём идёт совсем недолго, не стоит открытия файла — собирается обычным путём
  // длина считается по событию, а не по куску: анимированный эффект дробит событие на куски по кадру
  const runLen = new Map<string, number>()
  const evKey = (g: DirectSeg) => g.layers.map((l) => l.id).join('+')
  for (const g of segs) runLen.set(evKey(g), (runLen.get(evKey(g)) ?? 0) + g.frames)
  const short = (g: DirectSeg) => !g.still && g.layers.length === 1 && runLen.get(evKey(g))! < 6
  for (const g of segs)
    if (short(g))
      for (let i = g.first; i < g.first + g.frames; i++) {
        const t = start + i / fps
        for (const e of vevents) if (t >= e.start && t < e.start + e.length) slowIds.add(e.id)
      }
  return { segs: segs.filter((g) => !short(g)), slowIds }
}

/** Сообщение кодировщику для кадров [k, k+n) куска: значения по кадрам сжимаются до одного, если не меняются. */
function segMessage(seg: DirectSeg, k: number, n: number, fps: number) {
  const layerMsg = (L: DirectLayer) => {
    const pack = <T,>(a: T[]) => {
      const part = a.slice(k, k + n)
      const same = part.every((v) => JSON.stringify(v) === JSON.stringify(part[0]))
      return same ? part.slice(0, 1) : part
    }
    const alpha = pack(L.alpha)
    return {
      path: L.path,
      start: L.start + (k / fps) * L.rate,
      frames: n,
      rate: L.rate,
      ...(L.ops.length ? { ops: L.ops } : {}),
      ...(L.hdr ? { tm: true } : {}),
      ...(L.image ? { img: true, start: 0, rate: 1 } : {}),
      ...(L.mask.slice(k, k + n).some((v) => v[0]) ? { mask: pack(L.mask), xf: pack(L.xf), crop: pack(L.crop) } : {}),
      ...(L.clip.slice(k, k + n).some((v) => v[0]) ? { clip: pack(L.clip) } : {}),
      ...(alpha.length > 1 || alpha[0] < 0.9999 ? { alpha } : {}),
      // движение, поворот или обрезка хотя бы в одном кадре — отображение передаётся для всех кадров куска
      ...(L.plain.slice(k, k + n).every(Boolean) ? {} : { xf: pack(L.xf), crop: pack(L.crop) }),
    }
  }
  const [a, b] = seg.layers
  return { ...layerMsg(a), ...(b ? { b: [layerMsg(b)] } : {}) }
}

/** Перед рендером: все LUT проекта на месте — иначе ролик молча вышел бы без цветокоррекции. */
/** Таблицы грейда: виртуальный путь → файл .cube для кодировщика; нет файла — клип идёт обычным путём. */
function gradeFiles(ops: NativeOp[] | null): NativeOp[] | null {
  if (!ops) return ops
  const out: NativeOp[] = []
  for (const op of ops) {
    if (op.k === 'lut3d' && op.path.startsWith('grade:')) {
      const p = gradeFilePath(op.path)
      if (!p) return null
      out.push({ ...op, path: p })
    } else out.push(op)
  }
  return out
}

async function checkLuts(rawDoc: Doc = useEditor.getState().doc) {
  await prepareGradeFiles(flatDoc(rawDoc).events)
  const bad = await missingLuts(rawDoc)
  if (bad.length) throw new Error(`не найдены файлы LUT: ${bad.map((p) => p.split('/').pop()).join(', ')} — выберите их заново в эффекте «LUT (.cube)»`)
}

/** Сколько кадров последнего рендера jurasCodec прошло прямым путём (для отчёта). */
export let directFrames = 0
/** Время этапов последнего рендера jurasCodec, мс (для самотеста и поиска узких мест). */
export const renderTimes = { plan: 0, audio: 0, total: 0 }
/** Сколько раз за рендер перерисовывался слой поверх видео. */
export let overlayRenders = 0
/** Сколько неизменных кадров нарисовано (заставки, титры на фоне). */
export let stillRenders = 0
/** Замер обычного пути: мс на рендер кадра, чтение пикселей и ожидание передачи (для отчёта самотеста). */
export const slowStats = { render: 0, read: 0, send: 0, n: 0 }

export async function exportJurasCodec(o: ExportOptions, outPath: string): Promise<{ bytes: number; frames: number; mode: string }> {
  const { invoke } = await import('@tauri-apps/api/core')
  const s = useEditor.getState()
  const rawDoc = o.doc ?? s.doc
  const project = o.project ?? s.project
  await checkLuts(rawDoc)
  const W = even(project.width * o.scale)
  const H = even(project.height * o.scale)
  const fps = project.fps
  const [fpsNum, fpsDen] = fpsFraction(fps)
  const { start, end } = o.range
  const total = Math.max(1, Math.round((end - start) * fps))

  // звук сводится окнами по 30 с (с захлёстом 2 с для хвостов эффектов) — память не растёт с длиной проекта
  const sr = project.sampleRate
  const flatNow = flatDoc(rawDoc)
  const audible = flatNow.events.some(
    (e) => e.kind === 'audio' && !e.mute && !!e.mediaId && e.start < end && e.start + e.length > start && !flatNow.tracks.find((t) => t.id === e.trackId)?.mute,
  )
  const channels = o.audio && audible ? 2 : 0
  const avg = videoBitrate(o.preset, o.quality, W, H, fps)
  const mode = await invoke<string>('jc_enc_start', {
    args: {
      out: outPath,
      width: W,
      height: H,
      fps_num: fpsNum,
      fps_den: fpsDen,
      codec: PRESETS[o.preset].native ?? 'hevc',
      rate_mode: PRESETS[o.preset].rateMode ?? 'quality',
      quality: jcQuality(o.preset, o.quality),
      gop: o.preset === 'jurascodec' ? JC_GOP : 2,
      bitrate: avg,
      max_bitrate: Math.min(240e6, avg * 3),
      channels,
      audio_rate: project.sampleRate,
      hdr: o.hdr && (PRESETS[o.preset].native ?? 'hevc') === 'hevc' ? o.hdr : null,
    },
  })

  // ключевые кадры — на монтажных склейках видео (начало/конец событий)
  const cuts = new Set<number>()
  for (const e of flatNow.events) {
    if (e.kind !== 'video') continue
    for (const edge of [e.start, e.start + e.length]) {
      const fi = Math.round((edge - start) * fps)
      if (fi > 0 && fi < total) cuts.add(fi)
    }
  }

  // сообщения уходят параллельно (до 6 одновременно), нативная часть выстраивает их по номеру seq
  let seq = 0
  const queue: Promise<unknown>[] = []
  const send = async (type: number, data: Uint8Array, index: number, flags = 0) => {
    queue.push(invoke('jc_enc_write', data, { headers: { 'x-type': String(type), 'x-flags': String(flags), 'x-index': String(index), 'x-seq': String(seq++) } }))
    while (queue.length >= 6) await queue.shift()
  }

  // звук отправляется кусками по 1 с, чередуясь с кадрами — так кодировщику проще писать MP4
  const WIN = 30
  const PRE = prerollSeconds(rawDoc)
  const totalSamples = Math.round((end - start) * sr)
  let win: { k: number; L: Float32Array; R: Float32Array } | null = null
  const windowAt = async (k: number) => {
    if (win?.k === k) return win
    const ws = start + k * WIN
    const we = Math.min(end, ws + WIN)
    const from = Math.max(start, ws - PRE)
    const ta = performance.now()
    const buf = await mixAudio(from, we, sr, o.signal, rawDoc)
    renderTimes.audio += performance.now() - ta
    const off = Math.round((ws - from) * sr)
    const n = Math.round((we - ws) * sr)
    const L = buf ? buf.getChannelData(0).slice(off, off + n) : new Float32Array(n)
    const R = buf ? (buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)).slice(off, off + n) : L
    win = { k, L, R }
    return win
  }
  let audioPos = 0
  const sendAudioUntil = async (sample: number) => {
    if (!channels) return
    while (audioPos < Math.min(sample, totalSamples)) {
      const k = Math.floor(audioPos / (WIN * sr))
      const w = await windowAt(k)
      const local = audioPos - k * WIN * sr
      const n = Math.min(sr, w.L.length - local, totalSamples - audioPos)
      if (n <= 0) break
      const pcm = new Float32Array(n * 2)
      for (let q = 0; q < n; q++) {
        pcm[2 * q] = w.L[local + q] ?? 0
        pcm[2 * q + 1] = w.R[local + q] ?? 0
      }
      await send(2, new Uint8Array(pcm.buffer), audioPos)
      audioPos += n
    }
  }

  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  // холст на видеокарте: чтение кадра быстрее, чем у холста в памяти процессора (замер: 39 мс против 55 на 1080p)
  const ctx = canvas.getContext('2d', { willReadFrequently: false })!
  const tPlan = performance.now()
  const plan = o.direct === false ? null : await planDirect(start, total, fps, W, H, rawDoc, project)
  renderTimes.plan = performance.now() - tPlan
  renderTimes.audio = 0
  const tAll = performance.now()
  const segAt = new Map((plan?.segs ?? []).map((g) => [g.first, g]))
  const frames = await openFrameSources(start, end, false, plan ? plan.slowIds : undefined, rawDoc)
  directFrames = 0
  overlayRenders = 0
  stillRenders = 0
  let sentOverlay: string | null = null
  try {
    for (let i = 0; i < total; i++) {
      if (o.signal.aborted) throw new DOMException('Отменено', 'AbortError')
      const seg = segAt.get(i)
      if (seg?.still) {
        // неизменный кадр: рисуется один раз, кодировщик повторяет его нужное число раз
        await sendAudioUntil(Math.ceil(((i + seg.frames + fps) / fps) * project.sampleRate))
        await renderFrame(canvas, frames, start + i / fps, W, H, { doc: rawDoc, project })
        const px = new Uint8Array(4 + W * H * 4)
        new DataView(px.buffer).setUint32(0, seg.frames, true)
        px.set(new Uint8Array(ctx.getImageData(0, 0, W, H).data.buffer), 4)
        await send(7, px, i, cuts.has(i) ? 1 : 0)
        directFrames += seg.frames
        stillRenders++
        i += seg.frames - 1
        o.onProgress(i / total, i, total)
        continue
      }
      if (seg) {
        // слой поверх видео: перерисовывается и передаётся, только если изменился
        if (seg.overlay !== sentOverlay) {
          if (seg.overlay === null) await send(6, new Uint8Array(0), i)
          else {
            await renderFrame(canvas, frames, start + i / fps, W, H, { transparent: true, skip: new Set(seg.layers.map((l) => l.id)), doc: rawDoc, project })
            await send(6, new Uint8Array(ctx.getImageData(0, 0, W, H).data.buffer), i)
            overlayRenders++
          }
          sentOverlay = seg.overlay
        }
        // прямой путь: кодировщик сам читает исходник
        // частями по 5 с: прогресс обновляется чаще, а отмена срабатывает без долгого ожидания
        const CHUNK = Math.round(fps * 5)
        for (let k = 0; k < seg.frames; k += CHUNK) {
          if (o.signal.aborted) throw new DOMException('Отменено', 'AbortError')
          const n = Math.min(CHUNK, seg.frames - k)
          await sendAudioUntil(Math.ceil(((i + k + n + fps) / fps) * project.sampleRate))
          const json = new TextEncoder().encode(JSON.stringify(segMessage(seg, k, n, fps)))
          await send(5, json, i + k, k === 0 && cuts.has(i) ? 1 : 0)
          if ((i + k) % 5 === 0 || n > 1) o.onProgress((i + k + n) / total, i + k + n, total)
        }
        directFrames += seg.frames
        i += seg.frames - 1
        continue
      }
      const t0 = performance.now()
      await renderFrame(canvas, frames, start + i / fps, W, H, { doc: rawDoc, project })
      const t1 = performance.now()
      // конвейер: следующие кадры рендерятся, пока предыдущие передаются и кодируются
      const data = new Uint8Array(ctx.getImageData(0, 0, W, H).data.buffer)
      const t2 = performance.now()
      await sendAudioUntil(Math.ceil(((i + fps) / fps) * project.sampleRate))
      await send(1, data, i, cuts.has(i) ? 1 : 0)
      slowStats.render += t1 - t0
      slowStats.read += t2 - t1
      slowStats.send += performance.now() - t2
      slowStats.n++
      if (i % 5 === 0) o.onProgress(i / total, i, total)
    }
    await sendAudioUntil(Infinity)
    await Promise.all(queue)
    const [bytes, nframes, finalMode] = (await invoke<string>('jc_enc_finish')).split(' ')
    renderTimes.total = performance.now() - tAll
    o.onProgress(1, total, total)
    return { bytes: +bytes, frames: +nframes, mode: finalMode ?? mode }
  } catch (err) {
    await invoke('jc_enc_cancel').catch(() => {})
    throw err
  } finally {
    for (const f of frames.values()) f.close()
  }
}

export function defaultRange() {
  const s = useEditor.getState()
  return s.timeSel ?? { start: 0, end: projectEnd() }
}

// MovOutputFormat пригодится для ProRes в нативном движке
void MovOutputFormat
