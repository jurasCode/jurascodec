// Движок предпросмотра для веб-прототипа: синхронизирует HTMLMediaElement'ы
// с курсором таймлайна, композитит видеодорожки в <canvas>, микширует аудио
// через Web Audio. В нативной версии его заменит RenderEngine на Metal.

import { envAt, hasMask, IDENTITY, isIdentity, motionAt } from "@/lib/automation"
import { effectiveFades, fadeProgress } from "@/lib/fades"
import { applyFxPixels, canvasFilterSupported, setPreviewMode } from "@/lib/pixelfx"
import { applyFxGpu } from "@/lib/gpufx"
import { getSetting } from "@/lib/settings"
import { PIXEL_ONLY_FX } from "@/lib/dnd"
import { cellRect, flatDoc, type FlatEvent } from "@/lib/flatten"
import { cachedFrame } from "@/lib/previewCache"
import { buildChain, chainKey, ensureWorklet } from "@/lib/audiofx"
import { compositeOp } from "@/lib/blend"
import { setLutLoadedHandler } from "@/lib/curves"
import { fxListAt } from "@/lib/fxkeys"
import { imageObjectUrl } from "@/engine/media"
import { rateOf, mediaById, projectEnd, setCursor, speedAt, srcTime, useEditor } from '@/store/editor'
import { fontStack, TITLE_DEFAULTS, titleAnimProgress } from '@/lib/titles'
import type { Bus, Fx, Generator, Motion, TLEvent, Track } from '@/store/types'

interface Slot {
  el: HTMLVideoElement | HTMLAudioElement
  mediaId: string
  kind: 'video' | 'audio'
  gain?: GainNode
  pan?: StereoPannerNode
  connected: boolean
  src: string
  bus?: string // дорожка, на шину которой подключён звук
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

export interface RenderOpts {
  time?: number
  /** Точный размер кадра (экспорт). */
  size?: { w: number; h: number }
  /** Готовые кадры для событий (экспорт): событие → кадр. */
  sources?: Map<string, FrameSource>
  /** Прозрачный фон вместо чёрного (слой поверх видео для умного рендера). */
  transparent?: boolean
  /** События, которые не рисовать (видео снизу, которое кодировщик берёт прямо из файла). */
  skip?: Set<string>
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
  private renderQueued = false
  private wallStart = 0
  private cursorStart = 0

  audio: AudioContext | null = null
  private master: GainNode | null = null
  private analysers: AnalyserNode[] = []
  private meterBuf = new Float32Array(2048)

  constructor() {
    useEditor.subscribe((s, prev) => {
      if (s.playing) return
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

  private ensureAudio() {
    if (this.audio) {
      if (this.audio.state === 'suspended') void this.audio.resume()
      return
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
    this.master = master
    // модуль шумоподавления: после загрузки цепочки с ним перестраиваются
    void ensureWorklet(ctx).then(() => {
      for (const b of this.buses.values()) b.key = ''
      for (const b of this.mixBuses.values()) b.key = ''
      this.sync(useEditor.getState().cursor, useEditor.getState().playing)
    })
    this.updateMaster()
    for (const slot of this.slots.values()) this.connect(slot)
  }

  private updateMaster() {
    const s = useEditor.getState()
    if (this.master) this.master.gain.value = s.masterMute ? 0 : s.masterLevel
  }

  /** Шины дорожек: вход → эффекты дорожки → мастер. Перестраиваются при изменении эффектов. */
  private buses = new Map<string, { input: GainNode; key: string; output: AudioNode }>()

  /** Шины микшера: вход → эффекты шины → уровень → мастер. */
  private mixBuses = new Map<string, { input: GainNode; key: string; output: AudioNode; gain: GainNode }>()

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
      m.input.connect(chain.input)
      m.gain.disconnect()
      this.mixBuses.set(b.id, { input: m.input, key, output: chain.output, gain })
      return m.input
    }
    const input = this.audio.createGain()
    input.connect(chain.input)
    this.mixBuses.set(b.id, { input, key, output: chain.output, gain })
    return input
  }

  private bus(tr: Track, buses: Bus[] | undefined): GainNode | null {
    if (!this.audio || !this.master) return null
    const trackId = tr.id
    const fx = tr.afx
    // выход дорожки — в её шину микшера или в мастер
    const target = tr.busId ? buses?.find((b) => b.id === tr.busId) : undefined
    const out = target ? this.mixBus(target) : this.master
    if (!out) return null
    const key = chainKey(fx) + '|' + (target?.id ?? '')
    let b = this.buses.get(trackId)
    if (b && b.key === key) return b.input
    const chain = buildChain(this.audio, fx)
    chain.output.connect(out)
    if (b) {
      // старая цепочка: вход переподключается к новой, хвост отключается от мастера
      b.input.disconnect()
      b.input.connect(chain.input)
      b.output.disconnect()
      this.buses.set(trackId, { input: b.input, key, output: chain.output })
      return b.input
    }
    const input = this.audio.createGain()
    input.connect(chain.input)
    this.buses.set(trackId, { input, key, output: chain.output })
    return input
  }

  private connect(slot: Slot) {
    if (!this.audio || !this.master || slot.kind !== 'audio' || slot.connected) return
    const src = this.audio.createMediaElementSource(slot.el)
    slot.gain = this.audio.createGain()
    slot.pan = this.audio.createStereoPanner()
    src.connect(slot.gain).connect(slot.pan).connect(this.master)
    slot.connected = true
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
    if (!m?.url || m.kind === 'image') return null
    // превью видео — по прокси, если он есть и включён (звук и рендер — из оригинала)
    const src = e.kind === 'video' && m.proxyUrl && useEditor.getState().useProxies ? m.proxyUrl : m.url
    let s = this.slots.get(e.id)
    if (s && (s.mediaId !== m.id || s.src !== src)) {
      this.drop(e.id)
      s = undefined
    }
    if (!s) {
      const el = e.kind === 'video' ? document.createElement('video') : document.createElement('audio')
      el.preload = 'auto'
      el.crossOrigin = 'anonymous'
      if (el instanceof HTMLVideoElement) {
        el.muted = true
        el.playsInline = true
      }
      el.src = src
      el.addEventListener('seeked', () => this.requestRender())
      el.addEventListener('loadeddata', () => this.requestRender())
      s = { el, mediaId: m.id, kind: e.kind, connected: false, src }
      this.slots.set(e.id, s)
      this.connect(s)
    }
    return s
  }

  private drop(id: string) {
    const s = this.slots.get(id)
    if (!s) return
    s.el.pause()
    s.el.removeAttribute('src')
    s.el.load()
    this.slots.delete(id)
  }

  /** Дождаться загрузки фото (рендер в файл): иначе первые кадры с ним выйдут чёрными. */
  async ensureImage(mediaId: string) {
    const img = this.image(mediaId)
    if (!img) return
    for (let i = 0; i < 200 && !(img.complete && img.naturalWidth); i++) await new Promise((r) => setTimeout(r, 10))
    await img.decode().catch(() => {})
  }

  private image(mediaId: string): HTMLImageElement | null {
    const m = mediaById(mediaId)
    if (!m?.url) return null
    let img = this.images.get(mediaId)
    if (!img) {
      // локальная копия в памяти: картинку с диска WebKit иначе считает «чужой» и запрещает её читать
      const el = new Image()
      el.onload = () => this.requestRender()
      void imageObjectUrl(mediaId, m.url).then((u) => (el.src = u))
      img = el
      this.images.set(mediaId, img)
    }
    return img
  }

  /** Привести все медиаэлементы в соответствие с временем t. */
  private sync(t: number, playing: boolean) {
    const s = useEditor.getState()
    const doc = flatDoc(s.doc, s.multicamMode)
    const alive = new Set<string>()
    const tracks = new Map(doc.tracks.map((tr) => [tr.id, tr]))
    const audioSolo = doc.tracks.some((tr) => tr.kind === 'audio' && tr.solo)
    const rate = Math.abs(s.playRate)
    const fps = s.project.fps
    // кадр есть в кэше превью — видео не декодируем (звук идёт как обычно)
    const fromCache = !s.multicamMode && !!cachedFrame(t)

    for (const e of doc.events) {
      const tr = tracks.get(e.trackId)
      if (!tr || !e.mediaId) continue
      if (fromCache && e.kind === 'video') continue
      const m = mediaById(e.mediaId)
      if (!m || m.kind === 'image') continue
      const end = e.start + e.length
      const active = t >= e.start && t < end
      const soon = playing && !active && e.start > t && e.start - t < 1.0
      if (!active && !soon) continue
      const slot = this.slot(e)
      if (!slot) continue
      alive.add(e.id)
      const el = slot.el

      if (soon) {
        // предзагрузка: ставим на начало заранее, чтобы не было рывка на стыке
        if (!el.paused) el.pause()
        const first = srcTime(e, 0)
        if (Math.abs(el.currentTime - first) > 0.05 && !el.seeking) el.currentTime = first
        continue
      }

      // время исходника: скорость, кривая скорости, реверс
      const expected = Math.min(srcTime(e, t - e.start), Math.max(0, m.duration - 0.001))
      if (slot.gain && slot.pan) {
        const evs = doc.events.filter((x) => x.trackId === e.trackId)
        const [p] = fadeProgress(e, effectiveFades(e, evs, s.autoCrossfade), t)
        const audible = !tr.mute && !e.mute && (!audioSolo || tr.solo)
        // обратный звук в превью не воспроизводится (в готовом файле он есть)
        slot.gain.gain.value = audible && !e.reverse ? tr.level * envAt(tr.levelEnv, t, 1) * e.level * Math.sin((p * Math.PI) / 2) : 0
        slot.pan.pan.value = Math.max(-1, Math.min(1, envAt(tr.panEnv, t, tr.pan)))
        // звук события идёт через шину своей дорожки (эффекты дорожки)
        const input = this.bus(tr, doc.buses)
        if (input && slot.bus !== tr.id) {
          slot.pan.disconnect()
          slot.pan.connect(input)
          slot.bus = tr.id
        }
      }
      if (playing && s.playRate > 0 && !e.reverse) {
        el.playbackRate = Math.min(16, Math.max(0.0625, rate * rateOf(e) * speedAt(e, t - e.start)))
        if (el.paused) {
          el.currentTime = expected
          void el.play().catch(() => {})
        } else if (Math.abs(el.currentTime - expected) > 0.15) {
          el.currentTime = expected
        }
      } else {
        // пауза или реверс: элемент стоит, кадр выставляется перемоткой (реверс в превью — покадрово)
        if (!el.paused) el.pause()
        if (Math.abs(el.currentTime - expected) > 0.5 / fps && !el.seeking) el.currentTime = expected
      }
    }
    for (const [id, slot] of this.slots) {
      if (alive.has(id)) continue
      if (!doc.events.some((e) => e.id === id)) this.drop(id)
      else if (!slot.el.paused) slot.el.pause()
    }
  }

  // ------------------------------------------------------------ транспорт

  play(rate = 1) {
    const s = useEditor.getState()
    this.ensureAudio()
    let start = s.cursor
    if (s.loop && s.timeSel && (start < s.timeSel.start || start >= s.timeSel.end)) start = s.timeSel.start
    else if (!s.loop && start >= projectEnd() && projectEnd() > 0) start = 0
    useEditor.setState({ playing: true, playRate: rate, playOrigin: s.playing ? s.playOrigin : start, cursor: start })
    this.cursorStart = start
    this.wallStart = performance.now()
    cancelAnimationFrame(this.raf)
    this.raf = requestAnimationFrame(this.tick)
  }

  /** Изменить скорость без остановки (J/L). */
  setRate(rate: number) {
    const s = useEditor.getState()
    if (!s.playing) return this.play(rate)
    this.cursorStart = s.cursor
    this.wallStart = performance.now()
    useEditor.setState({ playRate: rate })
    for (const slot of this.slots.values()) slot.el.pause()
  }

  /** Пауза — курсор остаётся на месте (Enter). */
  pause() {
    cancelAnimationFrame(this.raf)
    for (const slot of this.slots.values()) slot.el.pause()
    const c = useEditor.getState().cursor
    useEditor.setState({ playing: false, playRate: 1, playOrigin: c })
    this.sync(c, false)
    this.requestRender()
  }

  /** Стоп — курсор возвращается туда, откуда начали (Пробел/Esc). */
  stop() {
    const s = useEditor.getState()
    if (!s.playing) return
    cancelAnimationFrame(this.raf)
    for (const slot of this.slots.values()) slot.el.pause()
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

  private tick = () => {
    const s = useEditor.getState()
    if (!s.playing) return
    let t = this.cursorStart + ((performance.now() - this.wallStart) / 1000) * s.playRate
    const end = projectEnd()
    if (s.loop && s.timeSel && t >= s.timeSel.end) {
      t = s.timeSel.start
      this.cursorStart = t
      this.wallStart = performance.now()
      for (const slot of this.slots.values()) slot.el.pause()
    } else if (t < 0 || (!s.loop && t > end + 0.25) || (s.loop && !s.timeSel && t > end)) {
      if (s.loop && t > end) {
        t = 0
        this.cursorStart = 0
        this.wallStart = performance.now()
      } else {
        useEditor.setState({ cursor: Math.max(0, Math.min(t, end)) })
        this.pause()
        return
      }
    }
    useEditor.setState({ cursor: t })
    this.sync(t, true)
    this.render()
    this.raf = requestAnimationFrame(this.tick)
  }

  // ------------------------------------------------------------ рендер кадра

  requestRender() {
    if (this.renderQueued) return
    this.renderQueued = true
    requestAnimationFrame(() => {
      this.renderQueued = false
      this.render()
    })
  }

  /** Отрендерить кадр в произвольный canvas (снимок, экспорт кадра). */
  render(target?: HTMLCanvasElement, opts: RenderOpts = {}) {
    const canvas = target ?? this.canvas
    if (!canvas) return
    const s = useEditor.getState()
    const { width: W0, height: H0 } = s.project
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
    setPreviewMode(!target)
    const cached = !target && !s.multicamMode ? cachedFrame(t) : null
    if (cached) {
      ctx.drawImage(cached, 0, 0, W, H)
      this.drawOverlays(ctx, s, target, W, H, scale)
      return
    }
    // сетка ракурсов мультикамеры — только в окне предпросмотра
    const doc = flatDoc(s.doc, s.multicamMode && !target)
    const videoTracks = doc.tracks.filter((tr) => tr.kind === 'video')
    const solo = videoTracks.some((tr) => tr.solo)
    // снизу вверх: верхняя дорожка — передний план
    for (const tr of [...videoTracks].reverse()) {
      if (tr.mute || (solo && !tr.solo)) continue
      const evs = doc.events.filter((e) => e.trackId === tr.id)
      let cleared = false
      for (const e of evs as FlatEvent[]) {
        if (e.mute || t < e.start || t >= e.start + e.length || opts.skip?.has(e.id)) continue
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
    const [p, type] = fadeProgress(e, effectiveFades(e, trackEvents, autoXf), t)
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
    if (pixelFx || masked) {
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
      this.drawContent(lctx, e, tr, t, W, H, sources, pc)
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
      if (m?.kind === 'image') {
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
        if (v && v.readyState >= 2 && v.videoWidth) {
          src = v
          sw = v.videoWidth
          sh = v.videoHeight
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
      case 'text': {
        const st = { ...TITLE_DEFAULTS, ...g }
        const size = Math.max(4, Math.round(H * st.size))
        // анимация появления/исчезновения
        const ap = titleAnimProgress(st, local, len)
        const ease = 1 - Math.pow(1 - ap, 3)
        ctx.save()
        if (st.anim === 'fade' || st.anim === 'slide' || st.anim === 'zoom') ctx.globalAlpha *= ease
        if (st.anim === 'slide') ctx.translate(0, (1 - ease) * size * 1.2)
        if (st.anim === 'zoom') {
          const z = 0.8 + 0.2 * ease
          ctx.translate(W * st.x, H * st.y)
          ctx.scale(z, z)
          ctx.translate(-W * st.x, -H * st.y)
        }
        ctx.font = `${st.italic ? 'italic ' : ''}${st.bold ? 700 : 500} ${size}px ${fontStack(st.font)}`
        ctx.textAlign = st.align
        ctx.textBaseline = 'middle'
        ctx.lineJoin = 'round'
        const lines = g.text.split('\n')
        const lh = size * 1.2
        const x = W * st.x
        const y0 = H * st.y - ((lines.length - 1) * lh) / 2
        if (st.box) {
          // подложка по самой широкой строке
          const wMax = Math.max(...lines.map((l) => ctx.measureText(l).width))
          const pad = size * 0.35
          const left = st.align === 'left' ? x : st.align === 'right' ? x - wMax : x - wMax / 2
          ctx.fillStyle = st.boxColor
          ctx.fillRect(left - pad, y0 - lh / 2 - pad / 2, wMax + pad * 2, lh * lines.length + pad)
        }
        if (st.shadow) {
          ctx.shadowColor = 'rgba(0,0,0,0.65)'
          ctx.shadowBlur = size / 5
          ctx.shadowOffsetY = size / 18
        }
        // печатная машинка: видна часть символов
        let budget = st.anim === 'type' ? Math.floor(lines.join('').length * ap) : Infinity
        lines.forEach((full, i) => {
          const line = full.slice(0, Math.max(0, budget))
          budget -= full.length
          const y = y0 + i * lh
          if (st.outline > 0) {
            ctx.strokeStyle = st.outlineColor
            ctx.lineWidth = size * st.outline * 2
            ctx.strokeText(line, x, y)
            ctx.shadowColor = 'transparent'
          }
          ctx.fillStyle = g.color
          ctx.fillText(line, x, y)
        })
        ctx.restore()
        break
      }
    }
    void local
  }
}

export const player = new Player()

// LUT загружается в фоне — после загрузки кадр перерисовывается
setLutLoadedHandler(() => player.requestRender())
