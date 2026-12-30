import { eventBuffer } from './eventAudio'
import { envAt } from '@/lib/automation'
import { fadeProgress, type Fades } from '@/lib/fades'
import { rateOf, speedAt, srcTime } from '@/store/editor'
import type { TLEvent, Track } from '@/store/types'

export function pcmToBuffer(ctx: BaseAudioContext, pcm: Float32Array, rate: number): AudioBuffer | null {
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
export async function nativeAudio(ctx: BaseAudioContext, path: string, from: number, dur: number, rate: number): Promise<AudioBuffer | null> {
  const { invoke } = await import('@tauri-apps/api/core')
  const raw = await invoke<ArrayBuffer>('jc_audio', { path, from: Math.max(0, from), dur, rate }).catch(() => null)
  if (!raw || raw.byteLength < 8) return null
  return pcmToBuffer(ctx, new Float32Array(raw), rate)
}

/** Запасной декодер для контейнеров, которые открывает WebKit, но не AVFoundation (например, WebM). */
export async function decodeWithWebCodecs(ctx: BaseAudioContext, url: string, from: number, dur: number) {
  try {
    const { ALL_FORMATS, AudioBufferSink, Input } = await import('mediabunny')
    const {mediaUrl}=await import('./mediaSource')
    const input = new Input({ source: mediaUrl(url), formats: ALL_FORMATS })
    try {
      const track = await input.getPrimaryAudioTrack()
      if (!track || !(await track.canDecode())) return null
      let out: AudioBuffer | null = null
      for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(Math.max(0, from - 0.1), from + dur)) {
        out ??= ctx.createBuffer(buffer.numberOfChannels, Math.ceil(dur * buffer.sampleRate), buffer.sampleRate)
        const offset = Math.round((timestamp - from) * out.sampleRate)
        if (offset >= out.length || offset + buffer.length <= 0) continue
        for (let c = 0; c < out.numberOfChannels; c++) {
          out.copyToChannel(buffer.getChannelData(c).subarray(Math.max(0, -offset)), c, Math.max(0, offset))
        }
      }
      return out
    } finally {
      input.dispose()
    }
  } catch {
    return null
  }
}

export interface LiveMix { gain?:AudioParam; pan?:AudioParam }

/** Одна и та же автоматизация для живого превью и экспорта. [a,b) — время проекта, when — часы Web Audio. */
export function scheduleAudio(
  ctx: BaseAudioContext, input: AudioNode, buffer: AudioBuffer, e: TLEvent, tr: Track, fades: Fades,
  a: number, b: number, when: number, offset: number, rate = 1, live?: LiveMix,
) {
  if (b <= a || offset >= buffer.duration || rate <= 0) return null
  buffer=eventBuffer(ctx,buffer,e)
  if (e.reverse) {
    // Кэш исходников общий. Разворачиваем только нужный диапазон в отдельном буфере.
    const span = srcTime(e, a - e.start) - srcTime(e, b - e.start)
    const i0 = Math.max(0, Math.round(offset * buffer.sampleRate))
    const n = Math.round(span * buffer.sampleRate)
    if (n <= 0) return null
    const reversed = ctx.createBuffer(buffer.numberOfChannels, n, buffer.sampleRate)
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const part = buffer.getChannelData(c).slice(i0, i0 + n).reverse()
      reversed.copyToChannel(part, c, n - part.length)
    }
    buffer = reversed
    offset = 0
  }
  const src = ctx.createBufferSource()
  src.buffer = buffer
  const gain = ctx.createGain()
  const pan = ctx.createStereoPanner()
  src.connect(gain).connect(pan)
  if (live) {
    // Громкость и баланс можно менять в микшере, не перезапуская источник.
    const level=ctx.createGain()
    level.gain.value=tr.level*e.level
    live.gain=level.gain
    pan.connect(level).connect(input)
  } else pan.connect(input)

  const duration = (b - a) / rate
  const steps = Math.max(2, Math.ceil((b - a) * 100) + 1)
  const g = new Float32Array(steps)
  const p = new Float32Array(steps)
  const sp = e.speedEnv?.length ? new Float32Array(steps) : null
  for (let i = 0; i < steps; i++) {
    const t = a + ((b - a) * i) / (steps - 1)
    const [f] = fadeProgress(e, fades, t)
    g[i] = (e.invertPhase?-1:1) * (live?1:tr.level*e.level) * envAt(tr.levelEnv, t, 1) * Math.sin((f * Math.PI) / 2)
    p[i] = Math.max(-1, Math.min(1, envAt(tr.panEnv, t, tr.pan)))
    if (sp) sp[i] = rate * rateOf(e) * speedAt(e, t - e.start)
  }
  gain.gain.setValueCurveAtTime(g, when, duration)
  if(live && !tr.panEnv?.length) {
    live.pan=pan.pan
    pan.pan.value=tr.pan
  }else pan.pan.setValueCurveAtTime(p, when, duration)
  if (sp) src.playbackRate.setValueCurveAtTime(sp, when, duration)
  else src.playbackRate.value = rate * rateOf(e)
  src.start(when, Math.max(0, offset))
  // Не проигрывать запас декодера за стыком, даже если следующий кадр видео опоздает.
  src.stop(when + duration)
  return src
}
