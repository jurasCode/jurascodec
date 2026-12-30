import { eventBuffer } from './eventAudio'
import { effectiveFades } from '@/lib/fades'
import { eventsIn, trackEvents } from '@/lib/trackEvents'
import { mediaById, rateOf, srcTime, useEditor } from '@/store/editor'
import type { Doc, MediaItem, TLEvent, Track } from '@/store/types'
import { decodeWithWebCodecs, nativeAudio, scheduleAudio, type LiveMix } from './audio'

// Окна привязаны к началу события, а не к кадру превью. При 48 кГц стерео кэш занимает до ~55 МБ.
const WINDOW = 6
const CACHE_SIZE = 24
const LOOKAHEAD = 1
const MAX_READS = 3

interface Voice extends LiveMix {
  event: TLEvent
  track: Track
  input: AudioNode
  url: string
  until: number
  fadeIn: number
  fadeOut: number
  source?: AudioBufferSourceNode
  retryAt?: number
  retries: number
}

function sameSource(a:TLEvent,b:TLEvent) {
  return a===b || (a.mediaId===b.mediaId && a.trackId===b.trackId && a.offset===b.offset &&
    a.rate===b.rate && a.start===b.start && a.length===b.length && a.reverse===b.reverse &&
    a.pitch===b.pitch && a.channels===b.channels && a.invertPhase===b.invertPhase && a.preservePitch===b.preservePitch &&
    a.speedEnv===b.speedEnv && a.fadeInCurve===b.fadeInCurve && a.fadeOutCurve===b.fadeOutCurve)
}
function adjust(param:AudioParam|undefined,value:number,when:number){
  if(!param)return
  if(param.setTargetAtTime)param.setTargetAtTime(value,when,.005)
  else param.value=value
}
function stopVoice(v: Voice) {
  v.source?.stop()
  v.source?.disconnect()
}

function* windows(doc: Doc, time: number, ahead: number, limit: number) {
  const solo = doc.tracks.some((t) => t.kind === 'audio' && t.solo)
  const tracks = new Map(doc.tracks.filter((t) => t.kind === 'audio' && !t.mute && (!solo || t.solo)).map((t) => [t.id, t]))
  for (const e of eventsIn(doc.events,time,time+ahead)) {
    if (e.kind !== 'audio' || e.mute || e.start > time + ahead || e.start + e.length <= time) continue
    const tr = tracks.get(e.trackId)
    const m = mediaById(e.mediaId)
    if (!tr || !m?.url || m.status !== 'ready') continue
    const maxSpeed = e.speedEnv?.reduce((max, p) => Math.max(max, p.v), 1) ?? 1
    const size = WINDOW / Math.max(1, rateOf(e) * maxSpeed)
    const end = Math.min(e.start + e.length, limit)
    const first = Math.max(0, Math.floor((time - e.start) / size))
    // У повреждённого проекта скорость может быть настолько велика, что i + 1 === i.
    for (let i = first; Number.isSafeInteger(i) && i - first < 256; i++) {
      const a = e.start + i * size
      if (a >= end || a > time + ahead) break
      const b = Math.min(e.start + (i + 1) * size, e.start + e.length)
      if (b <= time) continue
      const s0 = srcTime(e, a - e.start)
      const s1 = srcTime(e, b - e.start)
      const from = Math.max(0, Math.min(s0, s1))
      if (from >= m.duration || s0 === s1) continue
      yield { id: e.id + ':' + i, tr, e, m, a, until: Math.min(b, end), from, dur: Math.abs(s1 - s0) + 0.05 }
    }
  }
}

/** Источники планируются один раз по часам звукового устройства. Видео может пропускать кадры. */
export class PreviewAudio {
  private cache = new Map<string, Promise<AudioBuffer | null>>()
  private voices = new Map<string, Voice>()
  private ctx: BaseAudioContext
  private reading = 0
  private waiting: { start: () => void; cancel: () => void }[] = []

  constructor(ctx: BaseAudioContext) {
    this.ctx = ctx
  }

  private read(m: MediaItem, from: number, dur: number) {
    const key = JSON.stringify([m.id, m.url, from, dur])
    let promise = this.cache.get(key)
    if (promise) this.cache.delete(key)
    else {
      const ctx = this.ctx
      // jc_audio запускает отдельный процесс. Не заполняем очередь старыми позициями при перемотке.
      promise = new Promise<AudioBuffer | null>((resolve) => {
        const start = () => {
          this.reading++
          const native = m.path ? nativeAudio(ctx, m.path, from, dur, ctx.sampleRate) : Promise.resolve(null)
          void native.then((buf) => buf ?? decodeWithWebCodecs(ctx, m.url!, from, dur))
            .then(resolve, () => resolve(null))
            .finally(() => {
              this.reading--
              this.waiting.shift()?.start()
            })
        }
        if (this.reading < MAX_READS) start()
        else this.waiting.push({ start, cancel: () => {
          if (this.cache.get(key) === promise) this.cache.delete(key)
          resolve(null)
        } })
      })
      void promise.then((buf) => {
        if (!buf && this.cache.get(key) === promise) this.cache.delete(key)
      })
    }
    this.cache.set(key, promise)
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!)
    return promise
  }

  prime(doc: Doc, time: number) {
    return Promise.all(Array.from(windows(doc, time, 0, Infinity), (w) =>
      this.read(w.m, w.from, w.dur).then(buf=>buf&&eventBuffer(this.ctx,buf,w.e))))
  }

  stop(clearCache = false) {
    for (const task of this.waiting.splice(0)) task.cancel()
    for (const v of this.voices.values()) stopVoice(v)
    this.voices.clear()
    if (clearCache) this.cache.clear()
  }

  sync(doc: Doc, time: number, clock: number, rate: number, limit: number, bus: (tr: Track) => AudioNode | null) {
    const alive = new Set<string>()
    const pending: Promise<void>[] = []
    const ctx = this.ctx
    const auto = useEditor.getState().autoCrossfade
    for (const w of windows(doc, time, LOOKAHEAD * rate, limit)) {
      const { id, e, tr, m, a, until, from, dur } = w
      const input = bus(tr)
      if (!input) continue
      alive.add(id)
      const fades = effectiveFades(e, trackEvents(doc.events, tr.id), auto)
      const old = this.voices.get(id)
      let retries=0
      if (old) {
        if (sameSource(old.event,e) && old.track.levelEnv===tr.levelEnv && old.track.panEnv===tr.panEnv && old.input === input && old.url === m.url &&
          old.until === until && old.fadeIn === fades.fadeIn && old.fadeOut === fades.fadeOut) {
          if(old.track!==tr || old.event!==e){
            if(old.track.level*old.event.level!==tr.level*e.level)adjust(old.gain,tr.level*e.level,ctx.currentTime)
            if(old.track.pan!==tr.pan)adjust(old.pan,tr.pan,ctx.currentTime)
            old.event=e
            old.track=tr
          }
          // Ошибка чтения — не готовый голос. Оставляем до двух повторов в пределах
          // данного окна. Отдельных таймеров нет, Stop и перемотка удаляют запись.
          if(old.retryAt===undefined || ctx.currentTime<old.retryAt) continue
          retries=old.retries+1
        }
        stopVoice(old)
      }
      const voice: Voice = { event: e, track: tr, input, retries, url: m.url!, until, fadeIn: fades.fadeIn, fadeOut: fades.fadeOut }
      this.voices.set(id, voice)
      pending.push(this.read(m, from, dur).then((buf) => {
        // Пока декодировался кусок, пользователь мог нажать Stop, перемотать или заменить клип.
        if (this.voices.get(id) !== voice) return
        if (!buf) {
          if (voice.retries<2) voice.retryAt=ctx.currentTime+(voice.retries === 0 ? 0.125 : 0.5)
          return
        }
        // Подготовить обработанный буфер до чтения часов. Время вычислений
        // не сместит начало следующего окна при изменении тона.
        eventBuffer(ctx,buf,voice.event)
        const start = Math.max(a, time + Math.max(0, ctx.currentTime - clock) * rate)
        if (start >= until) return
        const when = clock + (start - time) / rate
        const offset = srcTime(e, (e.reverse ? until : start) - e.start) - from
        voice.source = scheduleAudio(ctx,input,buf,voice.event,voice.track,fades,start,until,when,offset,rate,voice) ?? undefined
      }))
    }
    for (const [id, voice] of this.voices) {
      if (alive.has(id)) continue
      stopVoice(voice)
      this.voices.delete(id)
    }
    return Promise.all(pending)
  }
}
