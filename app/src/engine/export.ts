// Экспорт (рендер) проекта в файл.
// Видео кодируется через WebCodecs: на macOS H.264/HEVC идут в аппаратный VideoToolbox (Media Engine),
// упаковка в контейнер — mediabunny. Кадры исходников декодируются последовательно (без seek на каждый кадр).
// Аудио микшируется офлайн (OfflineAudioContext) с огибающими, фейдами, панорамой, mute/solo.

import {
  ALL_FORMATS,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  MovOutputFormat,
  Output,
  VideoSampleSink,
  WebMOutputFormat,
  canEncodeAudio,
  canEncodeVideo,
  type VideoSample,
} from 'mediabunny'
import { envAt } from '@/lib/automation'
import { effectiveFades, fadeProgress } from '@/lib/fades'
import { mediaById, projectEnd, useEditor } from '@/store/editor'
import type { TLEvent } from '@/store/types'
import { player, type FrameSource } from './player'

export type ExportPreset = 'h264' | 'hevc' | 'av1' | 'vp9'
export type ExportQuality = 'low' | 'medium' | 'high' | 'very-high'

export interface ExportOptions {
  preset: ExportPreset
  quality: ExportQuality
  scale: number // 1, 0.5…
  range: { start: number; end: number }
  audio: boolean
  onProgress: (p: number, frame: number, total: number) => void
  signal: AbortSignal
}

export const PRESETS: Record<ExportPreset, { label: string; codec: 'avc' | 'hevc' | 'av1' | 'vp9'; ext: string; hw: boolean }> = {
  h264: { label: 'MP4 — H.264 (максимальная совместимость)', codec: 'avc', ext: 'mp4', hw: true },
  hevc: { label: 'MP4 — HEVC / H.265 (меньше размер, Apple)', codec: 'hevc', ext: 'mp4', hw: true },
  av1: { label: 'MP4 — AV1 (максимальное сжатие)', codec: 'av1', ext: 'mp4', hw: false },
  vp9: { label: 'WebM — VP9 + Opus (веб)', codec: 'vp9', ext: 'webm', hw: false },
}

// Бит на пиксель кадра для H.264; остальные кодеки эффективнее (коэффициенты ниже).
// 1080p30: низкое ≈ 4,4, среднее ≈ 7,5, высокое ≈ 12, очень высокое ≈ 20 Мбит/с; 4K — вчетверо больше.
const BPP: Record<ExportQuality, number> = { low: 0.07, medium: 0.12, high: 0.2, 'very-high': 0.32 }
const CODEC_EFFICIENCY: Record<ExportPreset, number> = { h264: 1, hevc: 0.65, av1: 0.55, vp9: 0.7 }

/** Битрейт видео, бит/с. */
export function videoBitrate(preset: ExportPreset, quality: ExportQuality, w: number, h: number, fps: number) {
  return Math.round(Math.min(150e6, Math.max(1e6, BPP[quality] * CODEC_EFFICIENCY[preset] * w * h * fps)))
}

export const AUDIO_BITRATE = { aac: 256_000, opus: 192_000 }

export async function supportedPresets(): Promise<Record<ExportPreset, boolean>> {
  const { width, height } = useEditor.getState().project
  const out = {} as Record<ExportPreset, boolean>
  for (const [k, p] of Object.entries(PRESETS)) out[k as ExportPreset] = await canEncodeVideo(p.codec, { width, height }).catch(() => false)
  return out
}

/** Чётные размеры кадра — требование большинства кодеров. */
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)

// ---------------------------------------------------------------- последовательный декод кадров

class EventFrames {
  private iter: AsyncGenerator<VideoSample, void, unknown> | null = null
  private cur: VideoSample | null = null
  private next: VideoSample | null = null
  private done = false
  private input: Input | null = null

  private e: TLEvent
  constructor(e: TLEvent) {
    this.e = e
  }

  async open() {
    const m = mediaById(this.e.mediaId)
    if (!m?.url) return
    const blob = await (await fetch(m.url)).blob()
    this.input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
    const track = await this.input.getPrimaryVideoTrack()
    if (!track) return
    const sink = new VideoSampleSink(track)
    this.iter = sink.samples(this.e.offset, this.e.offset + this.e.length + 1)
  }

  /** Кадр исходника для момента источника ts (последний кадр с timestamp ≤ ts). */
  async frameAt(ts: number): Promise<FrameSource | null> {
    if (!this.iter) return null
    if (!this.cur && !this.done) this.cur = await this.pull()
    if (!this.next && !this.done) this.next = await this.pull()
    while (this.next && this.next.timestamp <= ts + 1e-4) {
      this.cur?.close()
      this.cur = this.next
      this.next = this.done ? null : await this.pull()
    }
    if (!this.cur) return null
    return { src: this.cur.toCanvasImageSource(), w: this.cur.displayWidth, h: this.cur.displayHeight }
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

async function mixAudio(start: number, end: number, sampleRate: number, signal: AbortSignal): Promise<AudioBuffer | null> {
  const s = useEditor.getState()
  const { doc } = s
  const length = Math.ceil((end - start) * sampleRate)
  if (length <= 0) return null
  const ctx = new OfflineAudioContext(2, length, sampleRate)
  const master = ctx.createGain()
  master.gain.value = s.masterMute ? 0 : s.masterLevel
  master.connect(ctx.destination)
  const solo = doc.tracks.some((t) => t.kind === 'audio' && t.solo)
  const cache = new Map<string, AudioBuffer | null>()
  let any = false

  for (const tr of doc.tracks) {
    if (tr.kind !== 'audio' || tr.mute || (solo && !tr.solo)) continue
    const evs = doc.events.filter((e) => e.trackId === tr.id)
    for (const e of evs) {
      if (signal.aborted) throw new DOMException('Отменено', 'AbortError')
      if (e.mute) continue
      const a = Math.max(e.start, start)
      const b = Math.min(e.start + e.length, end)
      if (b <= a) continue
      const m = mediaById(e.mediaId)
      if (!m?.url) continue
      if (!cache.has(m.id)) {
        try {
          cache.set(m.id, await ctx.decodeAudioData(await (await fetch(m.url)).arrayBuffer()))
        } catch {
          cache.set(m.id, null)
        }
      }
      const buf = cache.get(m.id)
      if (!buf) continue
      any = true
      const src = ctx.createBufferSource()
      src.buffer = buf
      const gain = ctx.createGain()
      const pan = ctx.createStereoPanner()
      src.connect(gain).connect(pan).connect(master)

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
      src.start(a - start, e.offset + (a - e.start), b - a)
    }
  }
  if (!any) return null
  return ctx.startRendering()
}

// ---------------------------------------------------------------- экспорт

export async function exportProject(o: ExportOptions): Promise<Blob> {
  const s = useEditor.getState()
  const { project } = s
  const preset = PRESETS[o.preset]
  const W = even(project.width * o.scale)
  const H = even(project.height * o.scale)
  const fps = project.fps
  const { start, end } = o.range
  const total = Math.max(1, Math.round((end - start) * fps))

  const format = preset.ext === 'webm' ? new WebMOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' })
  const output = new Output({ format, target: new BufferTarget() })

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
  })
  output.addVideoTrack(video, { frameRate: fps })

  let audioBuf: AudioBuffer | null = null
  let audio: AudioBufferSource | null = null
  if (o.audio) {
    audioBuf = await mixAudio(start, end, project.sampleRate, o.signal)
    if (audioBuf) {
      const codec = preset.ext === 'webm' ? 'opus' : (await canEncodeAudio('aac')) ? 'aac' : 'opus'
      audio = new AudioBufferSource({ codec, bitrate: AUDIO_BITRATE[codec] })
      output.addAudioTrack(audio)
    }
  }

  await output.start()

  // декодеры для видеособытий диапазона
  const frames = new Map<string, EventFrames>()
  for (const e of s.doc.events) {
    const m = mediaById(e.mediaId)
    if (e.kind !== 'video' || m?.kind !== 'video' || e.start >= end || e.start + e.length <= start) continue
    const f = new EventFrames(e)
    try {
      await f.open()
      frames.set(e.id, f)
    } catch {
      f.close()
    }
  }

  try {
    for (let i = 0; i < total; i++) {
      if (o.signal.aborted) throw new DOMException('Отменено', 'AbortError')
      const t = start + i / fps
      const sources = new Map<string, FrameSource>()
      for (const [id, f] of frames) {
        const e = s.doc.events.find((x) => x.id === id)!
        if (t < e.start || t >= e.start + e.length) continue
        const fr = await f.frameAt(e.offset + (t - e.start))
        if (fr) sources.set(id, fr)
      }
      player.render(canvas, { time: t, sources, size: { w: W, h: H } })
      await video.add(i / fps, 1 / fps)
      if (i % 5 === 0) o.onProgress(i / total, i, total)
    }
    if (audio && audioBuf) await audio.add(audioBuf)
    await output.finalize()
  } catch (err) {
    await output.cancel().catch(() => {})
    throw err
  } finally {
    for (const f of frames.values()) f.close()
  }
  o.onProgress(1, total, total)
  const buf = (output.target as BufferTarget).buffer!
  return new Blob([buf], { type: preset.ext === 'webm' ? 'video/webm' : 'video/mp4' })
}

export function defaultRange() {
  const s = useEditor.getState()
  return s.timeSel ?? { start: 0, end: projectEnd() }
}

// MovOutputFormat пригодится для ProRes в нативном движке
void MovOutputFormat
