// Окно «Студия Shorts» (⌥V) в духе CapCut: слева ролики и авто-нарезка, по центру большое превью 9:16
// с полосой ролика (субтитры, реклама, обрезка краёв), справа — панель инструментов: Кадр, Текст, Реклама, Публикация.

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Captions, ChevronDown, Crop, Download, Eye, EyeOff, Megaphone, Pause, Play, Plus, ScanFace, Send, Sparkles, Trash2, Wand2, X } from 'lucide-react'
import { AdPanel, FramePanel, PublishPanel, TextPanel } from '@/components/StudioTabs'
import { player } from '@/engine/player'
import { coverScale, focusAt, newShort, overlayEvents, shortLength, suggestFragments, topVideoAt, SHORT_H, SHORT_W } from '@/lib/shorts'
import { autoProcess, cancelStudio, exportShorts, reveal, setShorts, updShort, useStudio, type StudioTool } from '@/lib/studio'
import { drawTitle } from '@/lib/titles'
import { cn } from '@/lib/utils'
import { mediaById, projectEnd, rateOf, setCursor, useEditor } from '@/store/editor'
import type { ShortClip, TLEvent } from '@/store/types'

const NO_SHORTS: ShortClip[] = []

const TOOLS: { id: StudioTool; label: string; icon: typeof Crop }[] = [
  { id: 'frame', label: 'Кадр', icon: Crop },
  { id: 'text', label: 'Текст', icon: Captions },
  { id: 'ad', label: 'Реклама', icon: Megaphone },
  { id: 'pub', label: 'Публикация', icon: Send },
]

export function ShortsStudio() {
  const open = useStudio((s) => s.open)
  if (!open) return null
  return <StudioInner />
}

function StudioInner() {
  const shorts = useEditor((s) => s.doc.shorts ?? NO_SHORTS)
  const { sel: selId, tool, busy } = useStudio()
  const timeSel = useEditor((s) => s.timeSel)
  const regions = useEditor((s) => s.doc.regions)
  const [addOpen, setAddOpen] = useState(false)
  const [expOpen, setExpOpen] = useState(false)
  const [hint, setHint] = useState<number | null>(null)
  const c = shorts.find((x) => x.id === selId) ?? shorts[0] ?? null

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      const typing = ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement
      if (ev.key === 'Escape' && !busy) useStudio.setState({ open: false })
      if (ev.code === 'Space' && !typing && c) {
        ev.preventDefault()
        ev.stopPropagation()
        togglePlay(c)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [busy, c])

  const upd = (patch: Partial<ShortClip>, label: string | null) => c && updShort(c.id, patch, label)

  // ------------------------------------------------------------ добавление роликов
  const add = (items: { start: number; end: number; name?: string }[]) => {
    if (!items.length) return []
    const made = items.map((it, i) => ({ ...newShort(it.start, it.end, shorts.length + i + 1), ...(it.name ? { name: it.name } : {}) }))
    setShorts(`Студия: роликов +${made.length}`, (l) => [...l, ...made])
    useStudio.setState({ sel: made[0].id })
    setCursor(made[0].start)
    setAddOpen(false)
    return made
  }
  const addFromSel = () => {
    if (!timeSel || timeSel.end - timeSel.start < 0.5) return toast.info('Выделите отрезок на линейке таймлайна')
    add([{ start: timeSel.start, end: timeSel.end }])
  }
  const addFromRegions = () => {
    if (!regions.length) return toast.info('В проекте нет регионов (R на таймлайне)')
    add(regions.map((r) => ({ start: r.start, end: r.end, name: r.label || undefined })))
  }
  const addFromCursor = () => {
    const cur = useEditor.getState().cursor
    const end = Math.min(projectEnd(), cur + 30)
    if (end - cur < 1) return toast.info('Поставьте курсор раньше конца проекта')
    add([{ start: cur, end }])
  }
  /** Авто-нарезка: найти живые фрагменты, сделать из них ролики и сразу проставить слежение за лицом и субтитры. */
  const autoCut = async () => {
    setHint(0)
    let made: ShortClip[] = []
    try {
      const list = await suggestFragments(new AbortController().signal, setHint)
      if (!list.length) return toast.info('Подходящих фрагментов 20–60 с не нашлось')
      made = add(list.map((x, i) => ({ start: x.start, end: x.end, name: `Shorts ${shorts.length + i + 1}` })))
    } catch (err) {
      return toast.error(`Авто-нарезка: ${String(err)}`)
    } finally {
      setHint(null)
    }
    const n = await autoProcess(made.map((x) => x.id))
    toast.success(`Готово роликов: ${made.length}`, { description: n ? 'С субтитрами и слежением за лицом' : undefined })
  }
  const magic = async () => {
    if (!c) return
    await autoProcess([c.id])
    useStudio.setState({ tool: 'text' })
  }
  const doExport = async (list: ShortClip[]) => {
    setExpOpen(false)
    const files = await exportShorts(list)
    if (files.length) toast.success(files.length === 1 ? 'Ролик готов' : `Готово роликов: ${files.length}`, { description: 'Фильмы/JurasCodec/Shorts', action: { label: 'Показать', onClick: () => void reveal(files[0]) } })
  }

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-[#101012] text-[13px] text-zinc-100 [color-scheme:dark]">
      {/* шапка */}
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-white/5 px-4">
        <div className="flex size-7 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-400 to-fuchsia-500">
          <Play className="size-3.5 fill-white text-white" />
        </div>
        <span className="text-[14px] font-semibold">Студия Shorts</span>
        <span className="text-zinc-500">{shorts.length ? `${shorts.length} ${plural(shorts.length, 'ролик', 'ролика', 'роликов')}` : ''}</span>
        <div className="ml-auto flex items-center gap-2">
          {busy ? (
            <div className="flex items-center gap-3 rounded-lg bg-white/5 px-3 py-1.5">
              <div className="w-56">
                <div className="truncate text-[11px] text-zinc-300">
                  {busy.n > 1 ? `${busy.i + 1}/${busy.n} · ` : ''}
                  {busy.what} · {Math.round(busy.p * 100)}%
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded bg-white/10">
                  <div className="h-full bg-gradient-to-r from-cyan-400 to-fuchsia-500" style={{ width: `${((busy.i + busy.p) / busy.n) * 100}%` }} />
                </div>
              </div>
              <button className="text-[12px] text-zinc-400 hover:text-white" onClick={cancelStudio}>
                Отмена
              </button>
            </div>
          ) : (
            <div className="relative">
              <div className="flex overflow-hidden rounded-lg bg-gradient-to-r from-cyan-500 to-fuchsia-500 font-semibold text-white">
                <button className="flex items-center gap-1.5 px-4 py-1.5 hover:bg-white/10 disabled:opacity-50" disabled={!c} onClick={() => c && doExport([c])}>
                  <Download className="size-4" /> Экспорт
                </button>
                <button className="border-l border-white/20 px-2 hover:bg-white/10 disabled:opacity-50" disabled={shorts.length < 2} onClick={() => setExpOpen(!expOpen)}>
                  <ChevronDown className="size-4" />
                </button>
              </div>
              {expOpen && (
                <Menu onClose={() => setExpOpen(false)}>
                  <MenuItem onClick={() => c && doExport([c])}>Этот ролик</MenuItem>
                  <MenuItem onClick={() => doExport(shorts)}>Все ролики ({shorts.length})</MenuItem>
                </Menu>
              )}
            </div>
          )}
          <button className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white disabled:opacity-40" disabled={!!busy} title="Закрыть (Esc)" onClick={() => useStudio.setState({ open: false })}>
            <X className="size-5" />
          </button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        {/* ролики */}
        <div className="flex w-64 shrink-0 flex-col border-r border-white/5">
          <div className="space-y-2 p-3">
            <button className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-fuchsia-500 px-3 py-2.5 font-semibold text-white shadow-lg shadow-fuchsia-500/20 hover:brightness-110 disabled:opacity-50" disabled={hint !== null || !!busy} onClick={autoCut}>
              <Sparkles className="size-4" />
              {hint !== null ? `Слушаю проект… ${Math.round(hint * 100)}%` : 'Авто-нарезка'}
            </button>
            <div className="relative">
              <button className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-white/5 px-3 py-2 hover:bg-white/10" onClick={() => setAddOpen(!addOpen)}>
                <Plus className="size-4" /> Добавить ролик
              </button>
              {addOpen && (
                <Menu onClose={() => setAddOpen(false)} left>
                  <MenuItem onClick={addFromSel}>Из выделения на таймлайне</MenuItem>
                  <MenuItem onClick={addFromCursor}>30 секунд от курсора</MenuItem>
                  <MenuItem onClick={addFromRegions}>По регионам проекта</MenuItem>
                </Menu>
              )}
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto px-3 pb-3">
            {shorts.map((x) => (
              <ShortCard key={x.id} c={x} active={x.id === c?.id} />
            ))}
            {!shorts.length && (
              <div className="rounded-xl border border-dashed border-white/10 p-4 text-center leading-relaxed text-zinc-500">
                Нажмите <b className="text-zinc-300">Авто-нарезка</b> — программа сама найдёт лучшие моменты, сделает вертикальные ролики с субтитрами и слежением за лицом.
              </div>
            )}
          </div>
        </div>

        {/* превью */}
        <div className="flex min-w-0 flex-1 flex-col items-center gap-3 px-6 py-4">
          {c ? (
            <>
              <div className="flex w-full max-w-xl items-center justify-between gap-2">
                <input
                  className="min-w-0 flex-1 bg-transparent text-[15px] font-semibold outline-none"
                  value={c.name}
                  onChange={(e) => upd({ name: e.target.value }, null)}
                  onBlur={() => upd({}, 'Студия: название')}
                />
                <button className="flex shrink-0 items-center gap-1.5 rounded-lg bg-white/5 px-3 py-1.5 hover:bg-white/10 disabled:opacity-40" disabled={!!busy} title="Слежение за лицом и субтитры одной кнопкой" onClick={magic}>
                  <Wand2 className="size-4 text-fuchsia-400" /> Сделать всё сам
                </button>
              </div>
              <Preview c={c} />
              <Transport c={c} />
              <Strip c={c} />
            </>
          ) : (
            <div className="m-auto text-zinc-500">Добавьте ролик слева</div>
          )}
        </div>

        {/* инструменты */}
        <div className={cn('flex shrink-0 border-l border-white/5', !c && 'pointer-events-none opacity-40')}>
          <div className="w-80 overflow-y-auto p-4">
            {c && tool === 'frame' && <FramePanel c={c} upd={upd} />}
            {c && tool === 'text' && <TextPanel c={c} upd={upd} />}
            {c && tool === 'ad' && <AdPanel c={c} upd={upd} />}
            {c && tool === 'pub' && <PublishPanel c={c} upd={upd} />}
          </div>
          <div className="flex w-[72px] flex-col gap-1 border-l border-white/5 p-2">
            {TOOLS.map((t) => (
              <button
                key={t.id}
                className={cn('flex flex-col items-center gap-1 rounded-xl py-2.5 text-[11px]', tool === t.id ? 'bg-white/10 text-white' : 'text-zinc-400 hover:bg-white/5 hover:text-zinc-200')}
                onClick={() => useStudio.setState({ tool: t.id })}
              >
                <t.icon className={cn('size-5', tool === t.id && 'text-cyan-400')} />
                {t.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

const plural = (n: number, one: string, few: string, many: string) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many)

function Menu({ children, onClose, left }: { children: React.ReactNode; onClose: () => void; left?: boolean }) {
  useEffect(() => {
    const h = () => onClose()
    const id = window.setTimeout(() => window.addEventListener('click', h), 0)
    return () => {
      clearTimeout(id)
      window.removeEventListener('click', h)
    }
  }, [onClose])
  return <div className={cn('absolute top-full z-10 mt-1 min-w-52 overflow-hidden rounded-xl border border-white/10 bg-zinc-800 py-1 shadow-xl', left ? 'left-0 right-0' : 'right-0')}>{children}</div>
}

function MenuItem({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button className="block w-full px-3 py-2 text-left hover:bg-white/10" onClick={onClick}>
      {children}
    </button>
  )
}

// ------------------------------------------------------------ карточка ролика

function ShortCard({ c, active }: { c: ShortClip; active: boolean }) {
  const thumb = useEditor((s) => {
    const hit = topVideoAt(s.doc, Math.min(c.end - 0.01, c.start + 0.5))
    if (!hit?.m.thumbs.length) return null
    const src = hit.e.offset + (c.start + 0.5 - hit.e.start) * rateOf(hit.e)
    return hit.m.thumbs.reduce((a, b) => (Math.abs(b.t - src) < Math.abs(a.t - src) ? b : a)).src
  })
  const busy = useStudio((s) => s.busy)
  return (
    <div
      className={cn('group flex cursor-pointer gap-2.5 rounded-xl p-1.5 ring-2', active ? 'bg-white/10 ring-cyan-400/70' : 'ring-transparent hover:bg-white/5')}
      onClick={() => {
        useStudio.setState({ sel: c.id })
        setCursor(c.start)
      }}
    >
      <div className="relative h-[72px] w-[41px] shrink-0 overflow-hidden rounded-md bg-zinc-800">
        {thumb && <img src={thumb} className="size-full object-cover" />}
        <span className="font-tc absolute inset-x-0 bottom-0 bg-black/60 text-center text-[9px]">{fmtDur(shortLength(c))}</span>
      </div>
      <div className="min-w-0 flex-1 py-0.5">
        <div className="truncate font-medium">{c.name}</div>
        <div className="mt-1 flex flex-wrap gap-1">
          {!!c.track?.length && <Badge icon={ScanFace} label="лицо" />}
          {!!c.subs?.length && <Badge icon={Captions} label="текст" />}
          {c.banner && <Badge icon={Megaphone} label="реклама" />}
        </div>
      </div>
      <button
        className="self-start rounded p-1 text-zinc-500 opacity-0 hover:text-rose-400 group-hover:opacity-100 disabled:hidden"
        disabled={!!busy}
        title="Удалить ролик"
        onClick={(e) => {
          e.stopPropagation()
          setShorts('Студия: удалить ролик', (l) => l.filter((x) => x.id !== c.id))
        }}
      >
        <Trash2 className="size-3.5" />
      </button>
    </div>
  )
}

function Badge({ icon: I, label }: { icon: typeof Crop; label: string }) {
  return (
    <span className="flex items-center gap-0.5 rounded bg-white/10 px-1 py-px text-[10px] text-zinc-300">
      <I className="size-2.5" /> {label}
    </span>
  )
}

/** 0:07.4 — минуты, секунды и десятые. */
const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`

const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

// ------------------------------------------------------------ превью 9:16

function togglePlay(c: ShortClip) {
  if (useEditor.getState().playing) return player.stop()
  const cur = useEditor.getState().cursor
  if (cur < c.start || cur >= c.end - 0.05) setCursor(c.start)
  player.play()
}

const imgCache = new Map<string, HTMLImageElement>()
function imageOf(url: string) {
  let im = imgCache.get(url)
  if (!im) {
    im = new Image()
    im.src = url
    im.onload = () => player.requestRender()
    imgCache.set(url, im)
  }
  return im.complete && im.naturalWidth ? im : null
}

const vidCache = new Map<string, HTMLVideoElement>()
function videoOf(url: string, local: number) {
  let v = vidCache.get(url)
  if (!v) {
    v = document.createElement('video')
    v.src = url
    v.muted = true
    v.playsInline = true
    v.preload = 'auto'
    v.addEventListener('loadeddata', () => player.requestRender())
    v.addEventListener('seeked', () => player.requestRender())
    vidCache.set(url, v)
  }
  if (v.readyState >= 2 && v.videoWidth) {
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 10
    const want = Math.max(0, Math.min(dur - 0.04, local))
    if (!v.seeking && Math.abs(v.currentTime - want) > 0.08) v.currentTime = want
    return v
  }
  return null
}

/** Слои поверх ролика (субтитры, реклама) — те же события, что уйдут в рендер. */
function drawOverlay(g: CanvasRenderingContext2D, c: ShortClip, t: number, W: number, H: number) {
  const { tracks, events } = overlayEvents(c, false)
  for (const tr of [...tracks].reverse()) {
    for (const e of events) {
      if (e.trackId !== tr.id || t < e.start || t >= e.start + e.length) continue
      drawEvent(g, e, t - e.start, W, H)
    }
  }
}

function drawEvent(g: CanvasRenderingContext2D, e: TLEvent, local: number, W: number, H: number) {
  g.save()
  g.globalAlpha = e.level * (e.fadeIn > 0 ? Math.min(1, local / e.fadeIn) : 1)
  if (e.gen?.type === 'text') drawTitle(g, e.gen, W, H, local, e.length)
  else if (e.gen?.type === 'solid') {
    g.fillStyle = e.gen.color
    g.fillRect(0, 0, W, H)
  } else if (e.gen?.type === 'gradient') {
    const gr = g.createLinearGradient(0, 0, W, H)
    gr.addColorStop(0, e.gen.color)
    gr.addColorStop(1, e.gen.color2)
    g.fillStyle = gr
    g.fillRect(0, 0, W, H)
  } else {
    const m = mediaById(e.mediaId)
    const pc = e.panCrop?.[0]
    if (m && pc) {
      let src: CanvasImageSource | null = null
      let sw = 0
      let sh = 0
      if (m.kind === 'video' && m.url) {
        const v = videoOf(m.url, local * (e.rate ?? 1))
        if (v) {
          src = v
          sw = v.videoWidth
          sh = v.videoHeight
        } else if (m.thumbs[0]?.src) {
          const im = imageOf(m.thumbs[0].src)
          if (im) {
            src = im
            sw = im.naturalWidth
            sh = im.naturalHeight
          }
        }
      } else if (m.url) {
        const im = imageOf(m.url)
        if (im) {
          src = im
          sw = im.naturalWidth
          sh = im.naturalHeight
        }
      }
      if (src && sw > 0 && sh > 0) {
        const k = Math.min(W / sw, H / sh) * (pc.scale ?? 1)
        const w = sw * k
        const h = sh * k
        g.drawImage(src, (W - w) / 2 + (pc.x ?? 0) * W, (H - h) / 2 + (pc.y ?? 0) * H, w, h)
      }
    }
  }
  g.restore()
}

function Preview({ c }: { c: ShortClip }) {
  const view = useRef<HTMLCanvasElement>(null)
  const [safe, setSafe] = useState(false)
  const busy = useStudio((s) => s.busy)
  const exporting = !!busy?.what.startsWith('Экспорт')
  const drag = useRef<{ y0: number; v0: number } | null>(null)

  useEffect(() => {
    const cv = view.current
    if (!cv || exporting) return
    const H = 960
    const W = Math.round((H * SHORT_W) / SHORT_H)
    cv.width = W
    cv.height = H
    const src = document.createElement('canvas')
    const small = document.createElement('canvas')
    let raf = 0
    const draw = () => {
      const s = useEditor.getState()
      const pw = s.project.width
      const ph = s.project.height
      const sw = Math.min(1920, Math.round(W * coverScale(pw, ph) * Math.max(1, c.zoom)))
      const sh = Math.round((sw * ph) / pw)
      player.render(src, { size: { w: sw, h: sh } })
      const g = cv.getContext('2d')!
      g.fillStyle = '#000'
      g.fillRect(0, 0, W, H)
      const fitW = W
      const fitH = (W * ph) / pw
      const cover = H / fitH
      g.imageSmoothingQuality = 'high'
      const t = s.cursor - c.start
      if (c.mode === 'fill') {
        const k = cover * Math.max(1, c.zoom)
        const dw = fitW * k
        const dh = fitH * k
        const x = (W - dw) / 2 - focusAt(c, t, pw, ph) * ((dw - W) / 2)
        g.drawImage(src, x, (H - dh) / 2, dw, dh)
      } else {
        if (c.mode === 'blur') {
          const k = cover * 1.05
          const f = Math.max(2, c.blur / 3)
          small.width = Math.max(2, Math.round((fitW * k) / f))
          small.height = Math.max(2, Math.round((fitH * k) / f))
          small.getContext('2d')!.drawImage(src, 0, 0, small.width, small.height)
          g.drawImage(small, (W - fitW * k) / 2, (H - fitH * k) / 2, fitW * k, fitH * k)
          g.fillStyle = 'rgba(0,0,0,0.25)'
          g.fillRect(0, 0, W, H)
        }
        const z = Math.max(1, c.zoom)
        g.drawImage(src, (W - fitW * z) / 2, (H - fitH * z) / 2, fitW * z, fitH * z)
      }
      drawOverlay(g, c, t, W, H)
      if (safe) {
        // безопасные зоны: снизу — подпись и кнопки, справа — лайки и комментарии (Shorts и TikTok)
        g.fillStyle = 'rgba(255,60,90,0.22)'
        g.fillRect(0, H * 0.8, W, H * 0.2)
        g.fillRect(W * 0.85, H * 0.35, W * 0.15, H * 0.45)
        g.fillRect(0, 0, W, H * 0.07)
      }
      if (drag.current && c.subs?.length) {
        const y = (c.subLook?.y ?? 0.68) * H
        g.strokeStyle = 'rgba(34,211,238,0.9)'
        g.setLineDash([8, 6])
        g.lineWidth = 2
        g.strokeRect(W * 0.05, y - H * 0.05, W * 0.9, H * 0.1)
        g.setLineDash([])
      }
    }
    const run = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(draw)
    }
    run()
    const un = useEditor.subscribe((s, p) => {
      if (s.cursor !== p.cursor || s.doc !== p.doc || s.media !== p.media) run()
      // воспроизведение останавливается в конце ролика
      if (s.playing && s.cursor >= c.end) {
        player.stop()
        setCursor(c.start)
      }
    })
    return () => {
      un()
      cancelAnimationFrame(raf)
    }
  }, [c, safe, exporting])

  // субтитры можно перетащить по высоте прямо на превью
  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!c.subs?.length) return
    const r = e.currentTarget.getBoundingClientRect()
    const y = (e.clientY - r.top) / r.height
    const v0 = c.subLook?.y ?? 0.68
    if (Math.abs(y - v0) > 0.07) return
    drag.current = { y0: y, v0 }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current
    if (!d) return
    const r = e.currentTarget.getBoundingClientRect()
    const y = Math.max(0.12, Math.min(0.85, d.v0 + (e.clientY - r.top) / r.height - d.y0))
    updShort(c.id, { subLook: { size: c.subLook?.size ?? 1, y } }, null)
  }
  const onUp = () => {
    if (!drag.current) return
    drag.current = null
    updShort(c.id, {}, 'Студия: положение субтитров')
  }

  return (
    <div className="relative min-h-0 flex-1">
      {exporting ? (
        <div className="flex h-full items-center justify-center rounded-xl bg-white/5 text-zinc-500" style={{ aspectRatio: '9 / 16' }}>
          Идёт экспорт…
        </div>
      ) : (
        <canvas
          ref={view}
          className={cn('h-full rounded-xl shadow-2xl shadow-black/60', c.subs?.length && 'cursor-ns-resize')}
          style={{ aspectRatio: '9 / 16' }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onDoubleClick={() => togglePlay(c)}
        />
      )}
      <button className="absolute -right-10 top-0 rounded-lg p-1.5 text-zinc-500 hover:bg-white/10 hover:text-white" title="Безопасные зоны Shorts / TikTok (где кнопки и подпись)" onClick={() => setSafe(!safe)}>
        {safe ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  )
}

function Transport({ c }: { c: ShortClip }) {
  const playing = useEditor((s) => s.playing)
  const cursor = useEditor((s) => s.cursor)
  const t = Math.max(0, Math.min(c.end, cursor) - c.start)
  return (
    <div className="flex items-center gap-4">
      <span className="font-tc w-20 text-right text-[12px] text-zinc-300">{clock(t)}</span>
      <button className="flex size-10 items-center justify-center rounded-full bg-white text-black hover:scale-105" title="Играть / пауза (пробел)" onClick={() => togglePlay(c)}>
        {playing ? <Pause className="size-4 fill-black" /> : <Play className="ml-0.5 size-4 fill-black" />}
      </button>
      <span className="font-tc w-20 text-[12px] text-zinc-500">{clock(shortLength(c))}</span>
    </div>
  )
}

/**
 * Полоса ролика: кусок проекта чуть шире ролика, яркая часть — ролик (края тянутся), розовый блок — реклама
 * (тянется по полосе), голубые штрихи — фразы субтитров. Щелчок — перейти.
 */
function Strip({ c }: { c: ShortClip }) {
  const cursor = useEditor((s) => s.cursor)
  const ref = useRef<HTMLDivElement>(null)
  const [view, setView] = useState(() => span(c.start, c.end))
  const drag = useRef<{ kind: 'start' | 'end' | 'ad' | 'seek'; x0: number; v0: number } | null>(null)
  useEffect(() => {
    if (!drag.current) setView(span(c.start, c.end))
  }, [c.id, c.start, c.end])
  const toT = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect()
    return view.a + ((clientX - r.left) / r.width) * (view.b - view.a)
  }
  const pct = (t: number) => `${((t - view.a) / (view.b - view.a)) * 100}%`
  const down = (kind: 'start' | 'end' | 'ad' | 'seek', v0: number) => (e: React.PointerEvent) => {
    e.stopPropagation()
    drag.current = { kind, x0: toT(e.clientX), v0 }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    if (kind === 'seek') setCursor(Math.max(c.start, Math.min(c.end, toT(e.clientX))))
  }
  const move = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    e.stopPropagation()
    const t = toT(e.clientX)
    if (d.kind === 'seek') setCursor(Math.max(c.start, Math.min(c.end, t)))
    else if (d.kind === 'start') updShort(c.id, { start: Math.max(0, Math.min(c.end - 1, t)) }, null)
    else if (d.kind === 'end') updShort(c.id, { end: Math.min(projectEnd(), Math.max(c.start + 1, t)) }, null)
    else if (c.banner) updShort(c.id, { banner: { ...c.banner, at: Math.max(0, Math.min(c.end - c.start - 0.1, d.v0 + t - d.x0)) } }, null)
  }
  const up = (e: React.PointerEvent) => {
    const d = drag.current
    if (!d) return
    e.stopPropagation()
    drag.current = null
    if (d.kind !== 'seek') {
      updShort(c.id, {}, d.kind === 'ad' ? 'Студия: место рекламы' : 'Студия: границы ролика')
      setView(span(c.start, c.end))
    }
  }
  const b = c.banner
  const len = c.end - c.start
  return (
    <div className="w-full max-w-xl select-none pb-1">
      <div ref={ref} className="relative h-12 cursor-pointer rounded-lg bg-white/5" onPointerDown={down('seek', 0)} onPointerMove={move} onPointerUp={up}>
        <div className="absolute inset-y-0 rounded-lg bg-gradient-to-r from-cyan-500/25 to-fuchsia-500/25 ring-2 ring-white/70" style={{ left: pct(c.start), width: `calc(${pct(c.end)} - ${pct(c.start)})` }}>
          {(c.subs ?? []).map((p, i) => (
            <div key={i} className="absolute bottom-1.5 h-1.5 rounded-full bg-cyan-300/80" style={{ left: `${(p.start / len) * 100}%`, width: `${((p.end - p.start) / len) * 100}%` }} />
          ))}
        </div>
        {b && (
          <div
            className="absolute top-1.5 flex h-5 min-w-5 cursor-grab items-center justify-center overflow-hidden rounded bg-fuchsia-500 text-[10px] font-medium text-white active:cursor-grabbing"
            style={{ left: pct(c.start + b.at), width: `calc(${pct(c.start + Math.min(b.at + b.dur, len))} - ${pct(c.start + b.at)})` }}
            title="Реклама — перетащите"
            onPointerDown={down('ad', b.at)}
            onPointerMove={move}
            onPointerUp={up}
          >
            <Megaphone className="size-3 shrink-0" />
          </div>
        )}
        {(['start', 'end'] as const).map((k) => (
          <div
            key={k}
            className="absolute inset-y-0 z-10 w-3 -translate-x-1/2 cursor-ew-resize"
            style={{ left: pct(k === 'start' ? c.start : c.end) }}
            title={k === 'start' ? 'Начало ролика — тяните' : 'Конец ролика — тяните'}
            onPointerDown={down(k, 0)}
            onPointerMove={move}
            onPointerUp={up}
          >
            <div className="mx-auto mt-3 h-6 w-1.5 rounded-full bg-white" />
          </div>
        ))}
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white" style={{ left: pct(Math.max(view.a, Math.min(view.b, cursor))) }} />
      </div>
    </div>
  )
}

/** Видимый кусок проекта на полосе: ролик и по 15 % его длины по бокам. */
function span(start: number, end: number) {
  const pad = Math.max(2, (end - start) * 0.15)
  return { a: Math.max(0, start - pad), b: Math.min(projectEnd(), end + pad) }
}
