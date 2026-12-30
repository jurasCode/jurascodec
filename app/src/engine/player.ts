// Предпросмотр: видео композитится в canvas, звук планируется по часам Web Audio.
import { PreviewAudio } from './previewAudio'
import { envAt, hasMask, IDENTITY, isIdentity, motionAt } from "@/lib/automation"
import { videoFade } from '@/lib/fades'
import { eventsIn, frameInstant, trackEvents } from '@/lib/trackEvents'
import { applyFxPixels, canvasFilterSupported, setPreviewMode } from "@/lib/pixelfx"
import { applyFxGpu } from "@/lib/gpufx"
import { getSetting } from "@/lib/settings"
import { PIXEL_ONLY_FX } from "@/lib/dnd"
import { cellRect, flatDoc, type FlatEvent } from "@/lib/flatten"
import { cachedFrame } from "@/lib/previewCache"
import { buildChain, chainKey, chainLatency, ensureWorklet } from "@/lib/audiofx"
import { compositeOp } from "@/lib/blend"
import { setLutLoadedHandler } from "@/lib/curves"
import { fxListAt } from "@/lib/fxkeys"
import { imageObjectUrl } from "@/engine/media"
import { rateOf, mediaById, projectEnd, setCursor, speedAt, srcTime, useEditor } from '@/store/editor'
import { drawTitle } from '@/lib/titles'
import type { Bus, Doc, Fx, Generator, Motion, ProjectSettings, TLEvent, Track } from '@/store/types'

interface Slot {
  el: HTMLVideoElement
  mediaId: string
  src: string
  hold?: HTMLCanvasElement
  presentable:boolean
  readyFrame?: number
  settling?: number
}

const fxFilter = (fx: Fx[], scale: number) =>
  fx
    .map((f) => {
      switch (f.type) {
        case 'brightness':
          return `brightness(${f.amount})`
        case 'contrast':
          return `contrast(${f.amount})`
        case 'saturate':
          return `saturate(${f.amount})`
        case 'grayscale':
          return `grayscale(${f.amount})`
        case 'sepia':
          return `sepia(${f.amount})`
        case 'invert':
          return `invert(${f.amount})`
        case 'blur':
          return `blur(${(f.amount * scale).toFixed(2)}px)`
        case 'hue':
          return `hue-rotate(${f.amount}deg)`
      }
    })
    .filter(Boolean)
    .join(' ') || 'none'

export interface FrameSource {
  src: CanvasImageSource
  w: number
  h: number
}

export interface PreviewSequence {
  doc:Doc
  duration:number
  toSource:(t:number)=>number
  fromSource:(t:number)=>number
  draw:(t:number)=>void
}

export interface RenderOpts {
  preview?:boolean
  time?: number
  /** Точный размер кадра (экспорт). */
  size?: { w: number; h: number }
  /** Готовые кадры для событий (экспорт): событие → кадр. */
  sources?: Map<string, FrameSource>
  /** Прозрачный фон вместо чёрного (слой поверх видео для умного рендера). */
  transparent?: boolean
  /** События, которые не рисовать (видео снизу, которое кодировщик берёт прямо из файла). */
  skip?: Set<string>
  /** Явный документ и настройки проекта (например, экспорт Shorts без подмены основного проекта). */
  doc?: Doc
  project?: ProjectSettings
}

function applyMotion(ctx: CanvasRenderingContext2D, m: Motion, W: number, H: number) {
  if (isIdentity(m)) return
  ctx.translate(W / 2 + m.x * W, H / 2 + m.y * H)
  ctx.rotate((m.rotation * Math.PI) / 180)
  ctx.scale(m.scale, m.scale)
  ctx.translate(-W / 2, -H / 2)
}

class Player {
  private canvas: HTMLCanvasElement | null = null
  private slots = new Map<string, Slot>()
  private images = new Map<string, HTMLImageElement>()
  private noise: HTMLCanvasElement | null = null
  private raf = 0
  private pulse: ConstantSourceNode | null = null
  private ticking = false
  private sequence:PreviewSequence|null=null
  private position=0
  private sequenceListeners=new Set<()=>void>()
  private renderQueued = false
  private renderFrameId = 0
  private clockStart = 0
  private transportId = 0
  private publishedCursor: number | null = null
  private preview: PreviewAudio | null = null
  private audition: HTMLMediaElement | null = null
  private recording = false
  private cursorStart = 0

  audio: AudioContext | null = null
  private master: GainNode | null = null
  private analysers: AnalyserNode[] = []
  private meterBuf = new Float32Array(2048)
  private meters = new Map<string,{out:AudioNode;meter:AnalyserNode}>()
  private resuming:AudioContext|null = null
  private recovery:number|undefined

  constructor() {
    if(typeof window!=='undefined'){
      document.addEventListener('visibilitychange',this.retime)
      window.addEventListener('pageshow',this.recoverAudio)
      window.addEventListener('focus',this.recoverAudio)
      navigator.mediaDevices?.addEventListener?.('devicechange',this.recoverAudio)
    }
    useEditor.subscribe((s, prev) => {
      if (s.sessionId !== prev.sessionId) {
        this.stopAudition()
        this.preview?.stop(true)
      }
      if (s.media !== prev.media) {
        const urls = new Map(s.media.map((m) => [m.id, m.url]))
        for (const m of prev.media) {
          if (urls.get(m.id) === m.url) continue
          this.images.delete(m.id)
        }
      }
      if(this.sequence && s.cursor!==prev.cursor && s.cursor!==this.publishedCursor){
        this.setSequencePosition(this.sequence.fromSource(s.cursor))
      }
      if (s.playing) {
        if (prev.playing && s.cursor !== prev.cursor && s.cursor !== this.publishedCursor) this.startAt(s.cursor)
        return
      }
      if (prev.playing) {
        this.recording = false
        this.halt()
      }
      if (s.startOpen && !prev.startOpen) this.stopAudition()
      if (s.cursor !== prev.cursor || s.doc !== prev.doc || s.multicamMode !== prev.multicamMode || s.useProxies !== prev.useProxies || s.media !== prev.media) this.sync(s.cursor, false)
      if (
        s.cursor !== prev.cursor ||
        s.doc !== prev.doc ||
        s.media !== prev.media ||
        s.project !== prev.project ||
        s.previewQuality !== prev.previewQuality ||
        s.previewSize !== prev.previewSize ||
        s.overlays !== prev.overlays ||
        s.multicamMode !== prev.multicamMode ||
        s.autoCrossfade !== prev.autoCrossfade ||
        s.useProxies !== prev.useProxies
      )
        this.requestRender()
    })
    useEditor.subscribe((s, prev) => {
      if (s.masterLevel !== prev.masterLevel || s.masterMute !== prev.masterMute) this.updateMaster()
    })
  }

  attach(canvas: HTMLCanvasElement | null) {
    this.canvas = canvas
    this.requestRender()
  }

  // ------------------------------------------------------------ аудиограф

  private resumeContext(ctx:AudioContext) {
    if(ctx.state==='running'||ctx.state==='closed'||this.resuming===ctx)return
    this.resuming=ctx
    void ctx.resume().catch(()=>{}).finally(()=>{if(this.resuming===ctx)this.resuming=null})
  }

  private recoverAudio=()=>{
    if(!this.audio || !useEditor.getState().playing || this.audio.state==='running')return
    const ctx=this.audio
    if(ctx.state==='closed'){
      this.halt()
      this.ensureAudio()
      this.startAt(useEditor.getState().cursor)
      return
    }
    this.resumeContext(ctx)
    if(this.recovery!==undefined)return
    this.recovery=window.setTimeout(()=>{
      this.recovery=undefined
      if(this.audio!==ctx || !useEditor.getState().playing || ctx.state==='running')return
      this.pause()
      void import('sonner').then(({toast})=>toast.warning('Устройство звука недоступно. Проверьте аудиовыход и возобновите воспроизведение.'))
    },2000)
  }

  private ensureAudio() {
    if (this.audio && this.audio.state!=='closed') {
      this.resumeContext(this.audio)
      return
    }
    if(this.audio){
      this.audio.onstatechange=null
      this.resetAudio()
      this.preview?.stop(true)
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' })
    const master = ctx.createGain()
    const splitter = ctx.createChannelSplitter(2)
    this.analysers = [ctx.createAnalyser(), ctx.createAnalyser()]
    for (const a of this.analysers) a.fftSize = 2048
    master.connect(ctx.destination)
    master.connect(splitter)
    splitter.connect(this.analysers[0], 0)
    splitter.connect(this.analysers[1], 1)
    this.audio = ctx
    ctx.onstatechange=()=>{
      if(ctx!==this.audio)return
      if(ctx.state==='running'){
        window.clearTimeout(this.recovery)
        this.recovery=undefined
      }else this.recoverAudio()
    }
    this.resumeContext(ctx)
    this.preview = new PreviewAudio(ctx)
    this.master = master
    // модуль шумоподавления: после загрузки цепочки с ним перестраиваются
    void ensureWorklet(ctx).then(() => {
      for (const b of this.buses.values()) b.key = ''
      for (const b of this.mixBuses.values()) b.key = ''
    })
    this.updateMaster()
  }

  private updateMaster() {
    const s = useEditor.getState()
    if (this.master) this.master.gain.value = s.masterMute ? 0 : s.masterLevel
  }

  /** Шины дорожек: вход → эффекты дорожки → выравнивание задержки → шина/мастер. Перестраиваются при изменении эффектов. */
  private buses = new Map<string, { input: GainNode; key: string; output: AudioNode; dispose: () => void }>()

  /** Шины микшера: вход → эффекты шины → уровень → мастер. */
  private mixBuses = new Map<string, { input: GainNode; key: string; output: AudioNode; gain: GainNode; dispose: () => void }>()

  private mixBus(b: Bus): GainNode | null {
    if (!this.audio || !this.master) return null
    const key = chainKey(b.afx)
    const m = this.mixBuses.get(b.id)
    if (m && m.key === key) {
      m.gain.gain.value = b.mute ? 0 : b.level
      return m.input
    }
    const chain = buildChain(this.audio, b.afx)
    const gain = this.audio.createGain()
    gain.gain.value = b.mute ? 0 : b.level
    chain.output.connect(gain).connect(this.master)
    if (m) {
      m.input.disconnect()
      m.dispose()
      m.gain.disconnect()
      m.input.connect(chain.input)
      this.mixBuses.set(b.id, { input: m.input, key, output: chain.output, gain, dispose: chain.dispose })
      return m.input
    }
    const input = this.audio.createGain()
    input.connect(chain.input)
    this.mixBuses.set(b.id, { input, key, output: chain.output, gain, dispose: chain.dispose })
    return input
  }

  private bus(tr: Track, buses: Bus[] | undefined, maxLat = 0): GainNode | null {
    if (!this.audio || !this.master) return null
    const trackId = tr.id
    const fx = tr.afx
    // выход дорожки — в её шину микшера или в мастер
    const target = tr.busId ? buses?.find((b) => b.id === tr.busId) : undefined
    const out = target ? this.mixBus(target) : this.master
    if (!out) return null
    const lag = Math.max(0, maxLat - (chainLatency(fx) + chainLatency(target?.afx)))
    const key = `${chainKey(fx)}|${target?.id ?? ''}|${lag}`
    const b = this.buses.get(trackId)
    if (b && b.key === key) return b.input
    const chain = buildChain(this.audio, fx)
    let tail: AudioNode = chain.output
    if (lag > 0) {
      const d = this.audio.createDelay(1)
      d.delayTime.value = lag / this.audio.sampleRate
      chain.output.connect(d)
      tail = d
    }
    tail.connect(out)
    const dispose = () => {
      chain.dispose()
      if (tail !== chain.output) tail.disconnect()
    }
    if (b) {
      // старая цепочка: останавливаем worklet-узлы и переподключаем вход к новой
      b.input.disconnect()
      b.dispose()
      b.input.connect(chain.input)
      this.buses.set(trackId, { input: b.input, key, output: tail, dispose })
      return b.input
    }
    const input = this.audio.createGain()
    input.connect(chain.input)
    this.buses.set(trackId, { input, key, output: tail, dispose })
    return input
  }

  // При остановке сбрасываем и хвосты эха/реверберации. Иначе они слышны поверх нового старта.
  private resetAudio() {
    this.preview?.stop()
    for (const b of this.buses.values()) {
      b.input.disconnect()
      b.dispose()
    }
    for (const b of this.mixBuses.values()) {
      b.input.disconnect()
      b.dispose()
      b.gain.disconnect()
    }
    for(const entry of this.meters.values())entry.meter.disconnect()
    this.meters.clear()
    this.buses.clear()
    this.mixBuses.clear()
  }

  /** Прослушивание в Trimmer или Студии и транспорт таймлайна взаимоисключающие. */
  auditionMedia(el: HTMLMediaElement) {
    if (useEditor.getState().playing) this.pause()
    this.stopAudition()
    this.audition = el
    void el.play().catch(() => {
      if (this.audition === el && el.paused) this.audition = null
    })
  }

  stopAudition(el?: HTMLMediaElement) {
    if (el && this.audition !== el) return
    this.audition?.pause()
    this.audition = null
  }

  /** Боковая ветвь измерения не подключается к выходу, поэтому звук не удваивается. */
  trackPeak(id:string) {
    const out=this.buses.get(id)?.output
    if(!this.audio || !out || !useEditor.getState().playing)return 0
    let tap=this.meters.get(id)
    if(tap?.out!==out){
      this.releaseMeter(id)
      const meter=this.audio.createAnalyser()
      meter.fftSize=2048
      out.connect(meter)
      tap={out,meter}
      this.meters.set(id,tap)
    }
    tap.meter.getFloatTimeDomainData(this.meterBuf)
    let peak=0
    for(let i=0;i<this.meterBuf.length;i++)peak=Math.max(peak,Math.abs(this.meterBuf[i]))
    return peak
  }

  releaseMeter(id:string) {
    const tap=this.meters.get(id)
    if(!tap)return
    try{tap.out.disconnect(tap.meter)}catch{ /* цепочка могла измениться */ }
    tap.meter.disconnect()
    this.meters.delete(id)
  }

  /** Пиковые уровни мастер-шины L/R (линейные 0..1+). */
  levels(): [number, number] {
    if (!this.audio || !useEditor.getState().playing) return [0, 0]
    return this.analysers.map((a) => {
      a.getFloatTimeDomainData(this.meterBuf)
      let m = 0
      for (let i = 0; i < this.meterBuf.length; i++) {
        const v = Math.abs(this.meterBuf[i])
        if (v > m) m = v
      }
      return m
    }) as [number, number]
  }

  // ------------------------------------------------------------ медиаэлементы

  private slot(e: TLEvent): Slot | null {
    const m = mediaById(e.mediaId)
    if (e.kind !== 'video' || !m?.url || m.kind === 'image') return null
    // превью видео — по прокси, если он есть и включён (звук и рендер — из оригинала)
    const src = m.proxyUrl && useEditor.getState().useProxies ? m.proxyUrl : m.url
    let s = this.slots.get(e.id)
    if (s && (s.mediaId !== m.id || s.src !== src)) {
      this.drop(e.id)
      s = undefined
    }
    if (!s) {
      const el = document.createElement('video')
      el.preload = 'auto'
      el.crossOrigin = 'anonymous'
      el.muted = true
      el.playsInline = true
      const slot:Slot={el,mediaId:m.id,src,presentable:false}
      this.slots.set(e.id,slot)
      // На Mac событие seeked может опережать появление кадра у композитора.
      // Ждём выдачи кадра. Для скрытого видео оставляем один резервный вызов.
      const current=()=>this.slots.get(e.id)===slot
      // readyState >= 2 ещё не гарантирует, что WebKit передал пиксели.
      // drawImage до выдачи первого кадра может блокировать главный поток на секунду.
      const presented=()=>{
        if(!current()||el.seeking||el.readyState<2||slot.presentable)return
        slot.presentable=true
        clearTimeout(slot.settling)
        if(!useEditor.getState().playing)this.requestRender()
      }
      const watch=()=>{
        if(!current())return
        slot.presentable=false
        clearTimeout(slot.settling)
        if(slot.readyFrame!==undefined)el.cancelVideoFrameCallback?.(slot.readyFrame)
        slot.readyFrame=el.requestVideoFrameCallback?.(()=>{
          slot.readyFrame=undefined
          presented()
        })
      }
      const ready=()=>{
        if(!current()||slot.presentable)return
        clearTimeout(slot.settling)
        slot.settling=window.setTimeout(presented,80)
      }
      el.addEventListener('seeking',watch)
      el.addEventListener('seeked',ready)
      el.addEventListener('loadeddata',ready)
      el.src=src
      watch()
      s=slot
    }
    return s
  }

  /** Видеодекодер крутится только вперёд. При покадровом поиске сохраняем
   * последний готовый кадр до следующего, без чтения пикселей на CPU. */
  private seekFrame(slot:Slot,time:number){
    const v=slot.el
    if(slot.presentable && !v.seeking && v.readyState>=2 && v.videoWidth && v.videoHeight){
      const hold=slot.hold??=document.createElement('canvas')
      const scale=Math.min(1,1920/Math.max(v.videoWidth,v.videoHeight))
      const w=Math.max(1,Math.round(v.videoWidth*scale)),h=Math.max(1,Math.round(v.videoHeight*scale))
      if(hold.width!==w||hold.height!==h){hold.width=w;hold.height=h}
      hold.getContext('2d')!.drawImage(v,0,0,w,h)
    }
    v.currentTime=time
  }

  private drop(id: string) {
    const s = this.slots.get(id)
    if (!s) return
    this.slots.delete(id)
    clearTimeout(s.settling)
    if(s.readyFrame!==undefined)s.el.cancelVideoFrameCallback?.(s.readyFrame)
    s.el.pause()
    s.el.removeAttribute('src')
    s.el.load()
  }

  /** Дождаться загрузки фото (рендер в файл): иначе первые кадры с ним выйдут чёрными. */
  async ensureImage(mediaId: string) {
    const img = this.image(mediaId)
    if (!img) throw new Error('Изображение недоступно')
    for (let i = 0; i < 200 && !(img.src && img.complete); i++) await new Promise((r) => setTimeout(r, 10))
    await img.decode().catch(() => {})
    if (!img.naturalWidth) throw new Error(`Не удалось прочитать изображение «${mediaById(mediaId)?.name ?? mediaId}»`)
  }

  private image(mediaId: string): HTMLImageElement | null {
    const m = mediaById(mediaId)
    if (!m?.url) return null
    let img = this.images.get(mediaId)
    if (!img) {
      // локальная копия в памяти: картинку с диска WebKit иначе считает «чужой» и запрещает её читать
      const el = new Image()
      el.onload = () => this.requestRender()
      void imageObjectUrl(mediaId, m.url).then((u) => (el.src = u)).catch(() => {
        if (this.images.get(mediaId) === el) this.images.delete(mediaId)
      })
      img = el
      this.images.set(mediaId, img)
    }
    return img
  }

  /** Привести все медиаэлементы в соответствие с временем t. */
  private sync(t: number, playing: boolean) {
    const s = useEditor.getState()
    if(this.sequence)t=this.position
    const doc = flatDoc(this.sequence?.doc??s.doc, !this.sequence&&s.multicamMode)
    const alive = new Set<string>()
    if (playing && this.preview && s.playRate > 0) {
      const busOf = (tr: Track) => tr.busId ? doc.buses?.find((x) => x.id === tr.busId) : undefined
      const maxLat = Math.max(0, ...doc.tracks.filter((tr) => tr.kind === 'audio').map((tr) => chainLatency(tr.afx) + chainLatency(busOf(tr)?.afx)))
      const limit = this.sequence?this.sequence.duration:!this.recording && s.loop && s.timeSel ? s.timeSel.end : Infinity
      const clock = this.clockStart + (t - this.cursorStart) / s.playRate
      void this.preview.sync(doc, t, clock, s.playRate, limit, (tr) => this.bus(tr, doc.buses, maxLat))
    }
    if(playing && document.hidden){
      for(const slot of this.slots.values()) if(!slot.el.paused)slot.el.pause()
      return
    }
    const rate = Math.abs(s.playRate)
    const fps = s.project.fps
    // кадр есть в кэше превью — видео не декодируем (звук идёт как обычно)
    const fromCache = !this.sequence && !s.multicamMode && !!cachedFrame(t)

    const pos=frameInstant(t)
    const span=playing?1:0
    const videoTracks=doc.tracks.filter(tr=>tr.kind==='video')
    const solo=videoTracks.some(tr=>tr.solo)
    const enabled=new Set(videoTracks.filter(tr=>!tr.mute&&(!solo||tr.solo)).map(tr=>tr.id))
    for (const e of fromCache?[]:eventsIn(doc.events,s.playRate<0?pos-span:pos,s.playRate<0?pos:pos+span)) {
      if (e.kind !== 'video' || !e.mediaId || e.mute || !enabled.has(e.trackId)) continue
      const m = mediaById(e.mediaId)
      if (!m || m.kind === 'image') continue
      const end = e.start + e.length
      const active = pos >= e.start && pos < end
      const soon = playing && !active && (s.playRate<0 ? end<=t && t-end<1 : e.start>t && e.start-t<1)
      if (!active && !soon) continue
      const slot = this.slot(e)
      if (!slot) continue
      alive.add(e.id)
      const el = slot.el

      if (soon) {
        // предзагрузка: ставим на начало заранее, чтобы не было рывка на стыке
        if (!el.paused) el.pause()
        const local=s.playRate<0?Math.max(0,e.length-1/fps):0
        const first = Math.min(srcTime(e, local), Math.max(0, m.duration-.001))
        if (Math.abs(el.currentTime - first) > 0.05 && !el.seeking) el.currentTime = first
        continue
      }

      // время исходника: скорость, кривая скорости, реверс
      const expected = Math.min(srcTime(e, t - e.start), Math.max(0, m.duration - 0.001))
      if (playing && s.playRate > 0 && !e.reverse) {
        const speed = Math.min(16, Math.max(0.0625, rate * rateOf(e) * speedAt(e, t - e.start)))
        if (el.playbackRate !== speed) el.playbackRate = speed
        if (el.paused && !el.ended) {
          if (!el.seeking && Math.abs(el.currentTime - expected) > 0.5 / fps) this.seekFrame(slot,expected)
          void el.play().catch(() => {})
        } else if (!el.seeking && Math.abs(el.currentTime - expected) > 0.15) {
          this.seekFrame(slot,expected)
        }
      } else {
        // пауза или реверс: элемент стоит, кадр выставляется перемоткой (реверс в превью — покадрово)
        if (!el.paused) el.pause()
        // На паузе следующего кадра может не быть. Последняя перемотка должна заменить предыдущую.
        // Ждём выдачи предыдущего кадра, иначе на каждом тике отменяем
        // незавершённый поиск. При ручной перемотке важнее последняя позиция.
        if (Math.abs(el.currentTime - expected) > 0.5 / fps &&
            (!playing || (!el.seeking && (slot.presentable || !el.readyState)))) this.seekFrame(slot,expected)
      }
    }
    for (const id of this.slots.keys()) if (!alive.has(id)) this.drop(id)
  }

  // ------------------------------------------------------------ транспорт

  // Временный монтаж, например 9:16 со стоп-кадром. Основа и её история
  // остаются в редакторе, звук и декодеры принадлежат одному транспорту.
  sequenceTime=()=>this.position
  subscribeSequence=(cb:()=>void)=>{
    this.sequenceListeners.add(cb)
    return ()=>{this.sequenceListeners.delete(cb)}
  }
  private setSequencePosition(t:number){
    this.position=Math.max(0,Math.min(this.sequence?.duration??0,t))
    this.sequenceListeners.forEach(cb=>cb())
  }
  private publishSequence(t:number){
    const sequence=this.sequence
    if(!sequence)return
    this.setSequencePosition(t)
    this.publishedCursor=sequence.toSource(this.position)
    if(useEditor.getState().cursor!==this.publishedCursor)useEditor.setState({cursor:this.publishedCursor})
    this.publishedCursor=null
  }
  seekSequence(t:number){
    if(!this.sequence)return
    this.publishSequence(t)
    if(useEditor.getState().playing)this.startAt(this.position)
    else {this.sync(this.position,false);this.requestRender()}
  }
  showSequence(sequence:PreviewSequence){
    if(useEditor.getState().playing)this.pause()
    this.stopAudition()
    this.sequence=sequence
    this.setSequencePosition(sequence.fromSource(useEditor.getState().cursor))
    this.sync(this.position,false)
    this.requestRender()
    return ()=>{
      if(this.sequence!==sequence)return
      if(useEditor.getState().playing)this.pause()
      this.sequence=null
      this.setSequencePosition(0)
      this.sync(useEditor.getState().cursor,false)
      this.requestRender()
    }
  }

  private halt() {
    clearTimeout(this.recovery)
    this.recovery=undefined
    this.transportId++
    this.ticking=false
    this.cancelTick()
    for (const slot of this.slots.values()) slot.el.pause()
    this.resetAudio()
  }

  private startAt(start: number) {
    this.halt()
    if(this.sequence)start=this.position
    this.recoverAudio()
    const id = this.transportId
    const s = useEditor.getState()
    let started = false
    const begin = () => {
      if (started || id !== this.transportId || !useEditor.getState().playing) return
      started = true
      this.cursorStart = start
      this.clockStart = this.audio!.currentTime
      this.sync(start, true)
      this.ticking=true
      this.queueTick()
    }
    if (s.playRate < 0 || !this.preview || this.recording) return begin()
    // Сначала получить начало звука, чтобы не потерять атаку. Медленный носитель не блокирует транспорт.
    const ready = this.preview.prime(flatDoc(this.sequence?.doc??s.doc,!this.sequence&&s.multicamMode), start)
    const timer = setTimeout(begin, 500)
    void ready.then(() => {
      clearTimeout(timer)
      begin()
    })
  }

  /** Подготовить воспроизведение до запуска микрофона, чтобы запись не опережала проект. */
  async prepareRecording() {
    this.pause()
    this.ensureAudio()
    const s = useEditor.getState()
    await Promise.race([
      this.preview!.prime(flatDoc(s.doc, s.multicamMode), s.cursor),
      new Promise((resolve) => setTimeout(resolve, 500)),
    ])
  }

  playRecording(start: number) {
    this.recording = true
    useEditor.setState({ playing: true, playRate: 1, playOrigin: start, cursor: start })
    this.startAt(start)
  }

  play(rate = 1) {
    if (this.recording || !Number.isFinite(rate)) return
    if(rate===0)return this.pause()
    const s = useEditor.getState()
    this.stopAudition()
    this.ensureAudio()
    if(this.sequence){
      if(this.position>=this.sequence.duration-.001)this.publishSequence(0)
      useEditor.setState({playing:true,playRate:1,playOrigin:useEditor.getState().cursor})
      return this.startAt(this.position)
    }
    const end = projectEnd()
    const range = s.loop ? s.timeSel : null
    let start = s.cursor
    if (rate < 0) {
      if (start <= (range?.start ?? 0) || start > (range?.end ?? end)) start = range?.end ?? end
    } else if (range && (start < range.start || start >= range.end)) start = range.start
    else if (!range && start >= end && end > 0) start = 0
    this.publishedCursor = start
    useEditor.setState({ playing: true, playRate: rate, playOrigin: s.playing ? s.playOrigin : start, cursor: start })
    this.publishedCursor = null
    this.startAt(start)
  }

  /** Изменить скорость без остановки (J/L). */
  setRate(rate: number) {
    if (this.recording || !Number.isFinite(rate)) return
    if (rate===0)return this.pause()
    if (!useEditor.getState().playing) return this.play(rate)
    useEditor.setState({ playRate: rate })
    this.startAt(useEditor.getState().cursor)
  }

  /** Пауза — курсор остаётся на месте (Enter). */
  pause() {
    this.stopAudition()
    const c = useEditor.getState().cursor
    useEditor.setState({ playing: false, playRate: 1, playOrigin: c })
    this.sync(c, false)
    this.requestRender()
  }

  /** Стоп — курсор возвращается туда, откуда начали (Пробел/Esc). */
  stop() {
    this.stopAudition()
    const s = useEditor.getState()
    if (!s.playing) return
    useEditor.setState({ playing: false, playRate: 1, cursor: s.playOrigin })
    this.sync(s.playOrigin, false)
    this.requestRender()
  }

  toggle() {
    if (useEditor.getState().playing) this.stop()
    else this.play()
  }

  togglePause() {
    if (useEditor.getState().playing) this.pause()
    else this.play()
  }

  playFromStart() {
    setCursor(0)
    this.play()
  }

  private cancelTick(){
    if(this.raf)cancelAnimationFrame(this.raf)
    this.raf=0
    if(this.pulse){
      this.pulse.onended=null
      this.pulse.disconnect()
      try{this.pulse.stop()}catch{ /* контекст звука закрыт */ }
      this.pulse=null
    }
  }

  private retime=()=>{
    if(this.renderFrameId){
      cancelAnimationFrame(this.renderFrameId)
      this.renderFrameId=0
      this.renderQueued=false
    }
    if(!this.ticking){
      this.requestRender()
      return
    }
    this.cancelTick()
    this.tick()
  }

  private queueTick(){
    if(!this.ticking)return
    const ctx=this.audio
    if(!document.hidden || !ctx || !ctx.createConstantSource){
      this.raf=requestAnimationFrame(this.tick)
      return
    }
    // В свёрнутом WKWebView requestAnimationFrame останавливается, таймеры замедляются.
    // Нулевой сигнал даёт onended по аудиочасам и не воспроизводит буфер клипа.
    const pulse=ctx.createConstantSource()
    this.pulse=pulse
    pulse.offset.value=0
    pulse.connect(ctx.destination)
    pulse.onended=()=>{
      pulse.disconnect()
      if(this.pulse!==pulse)return
      this.pulse=null
      this.tick()
    }
    const {cursor,playRate,timeSel,loop}=useEditor.getState()
    let delay=.125
    if(!this.sequence&&loop&&timeSel){
      const edge=playRate<0?timeSel.start:timeSel.end
      delay=Math.max(.012,Math.min(delay,Math.abs((edge-cursor)/playRate)))
    }
    pulse.start()
    pulse.stop(ctx.currentTime+delay)
  }

  private tick = () => {
    this.raf=0
    const transportId=this.transportId
    const s = useEditor.getState()
    if (!s.playing) return
    const now = this.audio!.currentTime
    let t = this.cursorStart + (now - this.clockStart) * s.playRate
    if(this.sequence){
      if(t>=this.sequence.duration || t<0){
        this.pause()
        this.seekSequence(0)
        return
      }
      this.publishSequence(t)
      if(!useEditor.getState().playing || transportId!==this.transportId)return
      this.sync(t,true)
      if(!document.hidden)this.render()
      this.queueTick()
      return
    }
    const end = projectEnd()
    const lo = s.timeSel?.start ?? 0
    const hi = s.timeSel?.end ?? end
    if (!this.recording && s.loop && hi > lo && (s.playRate > 0 ? t >= hi : t <= lo)) {
      t = s.playRate > 0 ? lo : hi
      this.cursorStart = t
      this.clockStart = now
      this.resetAudio()
      for (const slot of this.slots.values()) slot.el.pause()
    } else if (!this.recording && (t < 0 || ((!s.loop || hi <= lo) && t > end + 0.25))) {
      this.publishedCursor = Math.max(0, Math.min(t, end))
      useEditor.setState({ cursor: this.publishedCursor })
      this.publishedCursor = null
      this.pause()
      return
    }
    this.publishedCursor = t
    useEditor.setState({ cursor: t })
    this.publishedCursor = null
    if (!useEditor.getState().playing || transportId!==this.transportId) return
    this.sync(t, true)
    if(!document.hidden)this.render()
    this.queueTick()
  }

  // ------------------------------------------------------------ рендер кадра

  requestRender() {
    if (this.renderQueued || !this.canvas) return
    // На паузе seeked может прийти уже после остановки RAF свёрнутого окна.
    // Обновляем кадр по событию, не запускаем цикл отрисовки в фоне.
    if(document.hidden && useEditor.getState().playing)return
    this.renderQueued = true
    const draw=()=>{
      this.renderFrameId=0
      this.renderQueued=false
      if(!document.hidden || !useEditor.getState().playing)this.render()
    }
    if(document.hidden)queueMicrotask(draw)
    else this.renderFrameId=requestAnimationFrame(draw)
  }

  /** Отрендерить кадр в произвольный canvas (снимок, экспорт кадра). */
  render(target?: HTMLCanvasElement, opts: RenderOpts = {}) {
    if(!target && this.sequence){
      this.sequence.draw(Math.min(this.position,Math.max(0,this.sequence.duration-.00001)))
      return
    }
    const canvas = target ?? this.canvas
    if (!canvas) return
    const s = useEditor.getState()
    const proj = opts.project ?? s.project
    const { width: W0, height: H0 } = proj
    let scale = 1
    if (!target) {
      if (s.previewSize === 'half') scale = 0.5
      else if (s.previewSize === 'quarter') scale = 0.25
      else if (s.previewSize === 'auto') {
        const box = canvas.getBoundingClientRect()
        scale = Math.min(1, (box.width * devicePixelRatio) / W0 || 1)
      }
      if (s.previewQuality === 'draft') scale *= 0.5
    }
    if (opts.size) scale = opts.size.w / W0
    const W = opts.size?.w ?? Math.max(2, Math.round(W0 * scale))
    const H = opts.size?.h ?? Math.max(2, Math.round(H0 * scale))
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W
      canvas.height = H
    }
    const ctx = canvas.getContext('2d')!
    // экспорт (задан точный размер кадра) — всегда наилучшее масштабирование
    const exporting = !!opts.size
    ctx.imageSmoothingEnabled = exporting || s.previewQuality !== 'draft'
    ctx.imageSmoothingQuality = exporting || s.previewQuality === 'best' ? 'high' : s.previewQuality === 'good' ? 'medium' : 'low'
    ctx.globalAlpha = 1
    ctx.filter = 'none'
    ctx.fillStyle = '#000'
    if (opts.transparent) ctx.clearRect(0, 0, W, H)
    else ctx.fillRect(0, 0, W, H)

    const t = opts.time ?? s.cursor
    // превью в окне — быстрые приближения тяжёлых эффектов (LUT); рендер в файл — точная математика
    setPreviewMode(!target || !!opts.preview)
    const cached = !target && !s.multicamMode ? cachedFrame(t) : null
    if (cached) {
      ctx.drawImage(cached, 0, 0, W, H)
      this.drawOverlays(ctx, s, target, W, H, scale)
      return
    }
    // сетка ракурсов мультикамеры — только в окне предпросмотра
    const doc = flatDoc(opts.doc ?? s.doc, s.multicamMode && !target)
    const videoTracks = doc.tracks.filter((tr) => tr.kind === 'video')
    const solo = videoTracks.some((tr) => tr.solo)
    // снизу вверх: верхняя дорожка — передний план
    for (const tr of [...videoTracks].reverse()) {
      if (tr.mute || (solo && !tr.solo)) continue
      const evs = trackEvents(doc.events, tr.id)
      let cleared = false
      for (const e of eventsIn(evs,frameInstant(t)) as FlatEvent[]) {
        if (e.mute || opts.skip?.has(e.id)) continue
        if (!e.cell) {
          // режим наложения дорожки на всё, что под ней
          ctx.globalCompositeOperation = compositeOp(tr.blend)
          this.drawEvent(ctx, e, tr, evs, t, W, H, scale, s.autoCrossfade, opts.sources)
          ctx.globalCompositeOperation = 'source-over'
          continue
        }
        // ячейка сетки ракурсов: кадр ракурса уменьшен в свою клетку, активный обведён
        if (!cleared) {
          ctx.globalAlpha = 1
          ctx.filter = 'none'
          ctx.fillStyle = '#000'
          ctx.fillRect(0, 0, W, H)
          cleared = true
        }
        const r = cellRect(e.cell.i, e.cell.n, W, H)
        ctx.save()
        ctx.beginPath()
        ctx.rect(r.x, r.y, r.w, r.h)
        ctx.clip()
        ctx.translate(r.x, r.y)
        ctx.scale(1 / r.cols, 1 / r.rows)
        this.drawEvent(ctx, e, tr, evs, t, W, H, scale, false, opts.sources)
        ctx.restore()
        ctx.save()
        ctx.strokeStyle = e.cell.active ? '#3b82f6' : 'rgba(255,255,255,0.25)'
        ctx.lineWidth = e.cell.active ? Math.max(3, 4 * scale) : 1
        ctx.strokeRect(r.x + ctx.lineWidth / 2, r.y + ctx.lineWidth / 2, r.w - ctx.lineWidth, r.h - ctx.lineWidth)
        ctx.font = `600 ${Math.max(10, Math.round(H / 30))}px system-ui`
        ctx.fillStyle = 'rgba(0,0,0,0.6)'
        const label = e.cell.label
        const tw = ctx.measureText(label).width
        ctx.fillRect(r.x + 6, r.y + 6, tw + 12, Math.max(14, H / 24))
        ctx.fillStyle = e.cell.active ? '#93c5fd' : '#fff'
        ctx.textBaseline = 'top'
        ctx.fillText(label, r.x + 12, r.y + 9)
        ctx.restore()
      }
    }

    this.drawOverlays(ctx, s, target, W, H, scale)
  }

  private drawOverlays(ctx: CanvasRenderingContext2D, s: ReturnType<typeof useEditor.getState>, target: HTMLCanvasElement | undefined, W: number, H: number, scale: number) {
    if (s.overlays && !target) {
      ctx.globalAlpha = 1
      ctx.filter = 'none'
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'
      ctx.lineWidth = Math.max(1, scale)
      ctx.setLineDash([6 * scale, 6 * scale])
      for (const k of [0.05, 0.1]) ctx.strokeRect(W * k, H * k, W * (1 - 2 * k), H * (1 - 2 * k))
      ctx.setLineDash([])
      ctx.beginPath()
      for (const f of [1 / 3, 2 / 3]) {
        ctx.moveTo(W * f, 0)
        ctx.lineTo(W * f, H)
        ctx.moveTo(0, H * f)
        ctx.lineTo(W, H * f)
      }
      ctx.stroke()
    }
  }

  private drawEvent(
    ctx: CanvasRenderingContext2D,
    e: TLEvent,
    tr: Track,
    trackEvents: TLEvent[],
    t: number,
    W: number,
    H: number,
    scale: number,
    autoXf: boolean,
    sources?: Map<string, FrameSource>,
  ) {
    const [p, type] = videoFade(e, trackEvents, autoXf, t)
    let alpha = tr.level * envAt(tr.levelEnv, t, 1) * e.level
    ctx.save()
    if (p < 1) {
      if (type === 'fade') alpha *= p
      else if (type === 'dip') alpha *= Math.max(0, 2 * p - 1)
      else if (type === 'wipe') {
        ctx.beginPath()
        ctx.rect(0, 0, W * p, H)
        ctx.clip()
      } else if (type === 'iris') {
        ctx.beginPath()
        ctx.arc(W / 2, H / 2, (p * Math.hypot(W, H)) / 2, 0, Math.PI * 2)
        ctx.clip()
      }
    }
    if (alpha <= 0.001) return ctx.restore()
    ctx.globalAlpha = alpha

    const pc = motionAt(e.panCrop, t - e.start)
    const masked = hasMask(pc)
    // эффекты в момент кадра (ключевые кадры)
    const fx = fxListAt(e.fx, t - e.start)
    const pixelFx = fx.length > 0 && (!canvasFilterSupported() || fx.some((f) => PIXEL_ONLY_FX.includes(f.type)))
    if (e.adjustment && !fx.length) return ctx.restore()
    if (pixelFx || masked || e.adjustment) {
      // событие рисуется в отдельный слой: эффекты попиксельно (WebKit) и/или маска, затем слой накладывается
      if (!this.layer) this.layer = document.createElement('canvas')
      const L = this.layer
      if (L.width !== W || L.height !== H) {
        L.width = W
        L.height = H
      }
      const lctx = L.getContext('2d', { willReadFrequently: pixelFx })!
      lctx.setTransform(1, 0, 0, 1, 0, 0)
      lctx.clearRect(0, 0, W, H)
      lctx.imageSmoothingEnabled = ctx.imageSmoothingEnabled
      lctx.imageSmoothingQuality = ctx.imageSmoothingQuality
      lctx.save()
      this.drawContent(lctx, e, tr, t, W, H, sources, pc, e.adjustment ? ctx.canvas : undefined)
      lctx.restore()
      if (pixelFx && !(getSetting('gpuPreview') && applyFxGpu(L, fx, scale))) applyFxPixels(L, fx, scale)
      if (masked) this.applyMask(lctx, pc, tr, W, H)
      if (!pixelFx) ctx.filter = fxFilter(fx, scale)
      ctx.drawImage(L, 0, 0)
    } else {
      ctx.filter = fxFilter(fx, scale)
      this.drawContent(ctx, e, tr, t, W, H, sources, pc)
    }
    ctx.restore()
  }

  private maskLayer: HTMLCanvasElement | null = null

  /**
   * Маска Pan/Crop: фигура задаётся в координатах кадра события и движется вместе с Pan/Crop и Track Motion.
   * Растушёвка — через размытую тень фигуры (фильтры canvas в WebKit недоступны), инверсия — вырезание.
   */
  private applyMask(lctx: CanvasRenderingContext2D, pc: Motion, tr: Track, W: number, H: number) {
    if (!this.maskLayer) this.maskLayer = document.createElement('canvas')
    const M = this.maskLayer
    if (M.width !== W || M.height !== H) {
      M.width = W
      M.height = H
    }
    const m = M.getContext('2d')!
    m.setTransform(1, 0, 0, 1, 0, 0)
    m.clearRect(0, 0, W, H)
    m.save()
    const far = W * 3 + 1000 // фигура вне холста, на холст попадает только её размытая тень
    const feather = (pc.maskFeather ?? 0) * Math.min(W, H)
    m.translate(-far, 0)
    applyMotion(m, tr.motion ?? IDENTITY, W, H)
    applyMotion(m, pc, W, H)
    const cx = (pc.maskX ?? 0.5) * W
    const cy = (pc.maskY ?? 0.5) * H
    const mw = Math.max(1, (pc.maskW ?? 0.6) * W)
    const mh = Math.max(1, (pc.maskH ?? 0.6) * H)
    m.beginPath()
    if (pc.mask === 'ellipse') m.ellipse(cx, cy, mw / 2, mh / 2, 0, 0, Math.PI * 2)
    else m.rect(cx - mw / 2, cy - mh / 2, mw, mh)
    m.shadowColor = '#000'
    m.shadowBlur = feather
    m.shadowOffsetX = far
    m.fillStyle = '#000'
    m.fill()
    m.restore()
    lctx.save()
    lctx.setTransform(1, 0, 0, 1, 0, 0)
    lctx.globalCompositeOperation = pc.maskInvert ? 'destination-out' : 'destination-in'
    lctx.drawImage(M, 0, 0)
    lctx.restore()
  }

  private layer: HTMLCanvasElement | null = null

  /** Содержимое события (генератор или кадр медиа) с Track Motion и Pan/Crop. */
  private drawContent(
    ctx: CanvasRenderingContext2D,
    e: TLEvent,
    tr: Track,
    t: number,
    W: number,
    H: number,
    sources: Map<string, FrameSource> | undefined,
    pc: Motion,
    composite?: HTMLCanvasElement,
  ) {
    applyMotion(ctx, tr.motion ?? IDENTITY, W, H)
    applyMotion(ctx, pc, W, H)

    if (e.gen) {
      this.drawGenerator(ctx, e.gen, W, H, t - e.start, e.length)
    } else {
      const m = mediaById(e.mediaId)
      let src: CanvasImageSource | null = null
      let sw = 0
      let sh = 0
      if (composite) {
        src=composite
        sw=W
        sh=H
      } else if (m?.kind === 'image') {
        const img = this.image(m.id)
        if (img?.complete && img.naturalWidth) {
          src = img
          sw = img.naturalWidth
          sh = img.naturalHeight
        }
      } else if (sources) {
        const f = sources.get(e.id)
        if (f) {
          src = f.src
          sw = f.w
          sh = f.h
        }
      } else {
        const slot = this.slot(e)
        const v = slot?.el as HTMLVideoElement | undefined
        if (slot?.presentable && v && !v.seeking && v.readyState >= 2 && v.videoWidth) {
          src = v
          sw = v.videoWidth
          sh = v.videoHeight
        } else if (slot?.hold) {
          src=slot.hold
          sw=slot.hold.width
          sh=slot.hold.height
        }
      }
      if (src) {
        const k = Math.min(W / sw, H / sh)
        const dw = sw * k
        const dh = sh * k
        // обрезка (crop) в долях исходного кадра
        const cl = pc.cropL ?? 0
        const ct = pc.cropT ?? 0
        const cw = Math.max(0.01, 1 - cl - (pc.cropR ?? 0))
        const ch = Math.max(0.01, 1 - ct - (pc.cropB ?? 0))
        ctx.drawImage(src, cl * sw, ct * sh, cw * sw, ch * sh, (W - dw) / 2 + cl * dw, (H - dh) / 2 + ct * dh, cw * dw, ch * dh)
      } else if (m?.status === 'offline') {
        ctx.fillStyle = '#3a1f1f'
        ctx.fillRect(0, 0, W, H)
        ctx.fillStyle = '#f0a0a0'
        ctx.font = `${Math.round(H / 18)}px system-ui`
        ctx.textAlign = 'center'
        ctx.fillText(`Медиа офлайн: ${m.name}`, W / 2, H / 2)
      }
    }
  }

  private drawGenerator(ctx: CanvasRenderingContext2D, g: Generator, W: number, H: number, local: number, len = Infinity) {
    switch (g.type) {
      case 'solid':
        ctx.fillStyle = g.color
        ctx.fillRect(0, 0, W, H)
        break
      case 'gradient': {
        const grad = ctx.createLinearGradient(0, 0, W, H)
        grad.addColorStop(0, g.color)
        grad.addColorStop(1, g.color2)
        ctx.fillStyle = grad
        ctx.fillRect(0, 0, W, H)
        break
      }
      case 'checker': {
        const n = 16
        const c = W / n
        for (let y = 0; y * c < H; y++)
          for (let x = 0; x < n; x++) {
            ctx.fillStyle = (x + y) % 2 ? g.color : g.color2
            ctx.fillRect(x * c, y * c, c + 1, c + 1)
          }
        break
      }
      case 'bars': {
        const cols = ['#c0c0c0', '#c0c000', '#00c0c0', '#00c000', '#c000c0', '#c00000', '#0000c0']
        cols.forEach((c, i) => {
          ctx.fillStyle = c
          ctx.fillRect((i * W) / 7, 0, W / 7 + 1, H * 0.75)
        })
        ctx.fillStyle = '#101010'
        ctx.fillRect(0, H * 0.75, W, H * 0.25)
        break
      }
      case 'noise': {
        if (!this.noise) {
          this.noise = document.createElement('canvas')
          this.noise.width = 320
          this.noise.height = 180
        }
        const nctx = this.noise.getContext('2d')!
        const id = nctx.createImageData(320, 180)
        for (let i = 0; i < id.data.length; i += 4) {
          const v = Math.random() * 255
          id.data[i] = id.data[i + 1] = id.data[i + 2] = v
          id.data[i + 3] = 255
        }
        nctx.putImageData(id, 0, 0)
        ctx.imageSmoothingEnabled = false
        ctx.drawImage(this.noise, 0, 0, W, H)
        break
      }
      case 'text':
        drawTitle(ctx, g, W, H, local, len)
        break
    }
    void local
  }
}

export const player = new Player()

// LUT загружается в фоне — после загрузки кадр перерисовывается
setLutLoadedHandler(() => player.requestRender())
