import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { importDropped } from '@/engine/media'
import { toast } from 'sonner'
import { log, waitMediaReady } from '@/lib/log'
import { DND, TRANSITIONS } from '@/lib/dnd'
import { effectiveFades, FADE_CURVES } from '@/lib/fades'
import { commandById, isMac, shortcutOf } from '@/lib/hotkeys'
import { formatTimecode } from '@/lib/time'
import {
  addFx,
  beginGesture,
  endGesture,
  expandGroups,
  exitNest,
  insertMarker,
  insertTrack,
  insertTrackDoc,
  liveUpdate,
  placeGenerator,
  placeMedia,
  projectEnd,
  q,
  rateOf,
  recordEdit,
  selectEvents,
  setCursor,
  setTimeSel,
  setTransition,
  sourceLimit,
  updateEvents,
  useEditor,
  zoom,
} from '@/store/editor'
import type { FxType, TLEvent, TransitionType } from '@/store/types'
import type { NewTrackWhere } from '@/store/editor'
import { EDGE_PX, EventView } from './EventView'
import { RecordingLane } from './RecordingLane'
import { EnvelopeLayer } from "./EnvelopeLayer"
import { Ruler } from './Ruler'
import { RULER_H } from './rulerMath'
import { HEADER_W, TrackHeader } from './TrackHeader'
import { TimelineToolbar } from './TimelineToolbar'

const get = useEditor.getState
const SNAP_PX = 8
const isMod = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey)

/** move, обрезка, фейды; slip — содержимое внутри события (⌥), slide — событие с подрезкой соседей (⌘⌥),
 *  stretch — растяжение конца с изменением скорости (⌘). */
type DragMode = 'move' | 'trim-start' | 'trim-end' | 'fade-in' | 'fade-out' | 'slip' | 'slide' | 'stretch' | 'roll'

export function Timeline() {
  const doc = useEditor((s) => s.doc)
  const media = useEditor((s) => s.media)
  const pps = useEditor((s) => s.pxPerSec)
  const selectedIds = useEditor((s) => s.selectedIds)
  const autoXf = useEditor((s) => s.autoCrossfade)

  const scroller = useRef<HTMLDivElement>(null)
  const headerCol = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ left: 0, width: 1200 })
  const [snapT, setSnapT] = useState<number | null>(null)
  const [newTrackHint, setNewTrackHint] = useState<NewTrackWhere | null>(null)
  const [ctxEvent, setCtxEvent] = useState<string | null>(null)
  const zoomAnchor = useRef<{ t: number; offset: number } | null>(null)
  const prevPps = useRef(pps)

  const laneW = Math.max(100, view.width)
  const end = projectEnd(doc)
  const contentW = Math.ceil(Math.max(laneW, (end + Math.max(30, (laneW / pps) * 0.5)) * pps))
  const tracksH = doc.tracks.reduce((a, t) => a + t.height, 0)
  const selSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const mediaMap = useMemo(() => new Map(media.map((m) => [m.id, m])), [media])
  const byTrack = useMemo(() => {
    const m = new Map<string, TLEvent[]>()
    for (const t of doc.tracks) m.set(t.id, [])
    for (const e of doc.events) m.get(e.trackId)?.push(e)
    return m
  }, [doc])

  // ------------------------------------------------------------ координаты

  const timeAt = useCallback((clientX: number) => {
    const r = content.current!.getBoundingClientRect()
    return (clientX - r.left) / get().pxPerSec
  }, [])

  const trackAt = useCallback((clientY: number) => {
    const r = content.current!.getBoundingClientRect()
    let y = clientY - r.top - RULER_H
    const tracks = get().doc.tracks
    for (let i = 0; i < tracks.length; i++) {
      if (y < tracks[i].height) return y < 0 ? -1 : i
      y -= tracks[i].height
    }
    return -1
  }, [])

  /** Над первой дорожкой — 'new:top', под последней — 'new:bottom', иначе null. */
  const newTrackZone = useCallback((clientY: number): NewTrackWhere | null => {
    const r = content.current!.getBoundingClientRect()
    const y = clientY - r.top - RULER_H
    const total = get().doc.tracks.reduce((a, t) => a + t.height, 0)
    if (y < 0) return 'new:top'
    if (y >= total) return 'new:bottom'
    return null
  }, [])

  // ------------------------------------------------------------ прокрутка и масштаб

  useEffect(() => {
    const el = scroller.current!
    const update = () => setView({ left: el.scrollLeft, width: el.clientWidth })
    const syncHeaders = () => {
      if (headerCol.current) headerCol.current.scrollTop = el.scrollTop
    }
    el.addEventListener('scroll', syncHeaders)
    update()
    let raf = 0
    const onScroll = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(update)
    }
    el.addEventListener('scroll', onScroll)
    const ro = new ResizeObserver(update)
    ro.observe(el)

    const onWheel = (e: WheelEvent) => {
      const s = get()
      const pinch = e.ctrlKey && isMac
      const wantZoom = pinch || (s.wheelZoom && !e.shiftKey && !isMod(e) && Math.abs(e.deltaY) > Math.abs(e.deltaX))
      if (wantZoom) {
        e.preventDefault()
        const r = el.getBoundingClientRect()
        const offset = e.clientX - r.left
        zoomAnchor.current = { t: (el.scrollLeft + offset) / s.pxPerSec, offset }
        zoom(Math.exp(-e.deltaY * (pinch ? 0.01 : 0.0025)))
      } else if (e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })

    const onFit = () => {
      const w = el.clientWidth
      useEditor.setState({ pxPerSec: Math.max(0.5, (w * 0.95) / Math.max(10, projectEnd())) })
      zoomAnchor.current = { t: 0, offset: 0 }
    }
    const onCenter = () => {
      el.scrollLeft = get().cursor * get().pxPerSec - el.clientWidth / 2
    }
    window.addEventListener('jc:zoom-fit', onFit)
    window.addEventListener('jc:center', onCenter)
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('scroll', syncHeaders)
      el.removeEventListener('wheel', onWheel)
      window.removeEventListener('jc:zoom-fit', onFit)
      window.removeEventListener('jc:center', onCenter)
      ro.disconnect()
    }
  }, [])

  // после смены масштаба сохраняем точку привязки (мышь или курсор) на месте
  useLayoutEffect(() => {
    const el = scroller.current!
    if (prevPps.current === pps) return
    const a = zoomAnchor.current
    if (a) el.scrollLeft = a.t * pps - a.offset
    else {
      const c = get().cursor
      const off = c * prevPps.current - el.scrollLeft
      el.scrollLeft = c * pps - (off >= 0 && off <= el.clientWidth ? off : el.clientWidth / 2)
    }
    zoomAnchor.current = null
    prevPps.current = pps
  }, [pps])

  // автопрокрутка за курсором
  useEffect(
    () =>
      useEditor.subscribe((s, p) => {
        if (s.cursor === p.cursor) return
        const el = scroller.current
        if (!el) return
        const x = s.cursor * s.pxPerSec
        const w = el.clientWidth
        if (x > el.scrollLeft + w - 4) el.scrollLeft = s.playing ? x - w * 0.1 : x - w + 40
        else if (x < el.scrollLeft) el.scrollLeft = s.playing ? x - w * 0.1 : x - 40
      }),
    [],
  )

  // файлы из Finder (настольная версия): кладём на таймлайн, если бросили над ним
  useEffect(() => {
    const onNative = (ev: Event) => {
      const { ids, x, y } = (ev as CustomEvent<{ ids: string[]; x: number; y: number }>).detail
      const el = scroller.current
      if (!el) return
      const r = el.getBoundingClientRect()
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return
      let at = Math.max(0, timeAt(x))
      const ti = trackAt(y)
      const trackId = ti >= 0 ? get().doc.tracks[ti].id : newTrackZone(y)
      for (const id of ids) {
        const m = get().media.find((mm) => mm.id === id)
        if (m?.status !== "ready") continue
        placeMedia(id, at, trackId)
        at += m.kind === "image" ? 5 : m.duration
      }
    }
    window.addEventListener("jc:native-drop", onNative)
    return () => window.removeEventListener("jc:native-drop", onNative)
  }, [timeAt, trackAt, newTrackZone])

  // ------------------------------------------------------------ привязка

  const snapPoints = (exclude: Set<string>) => {
    const s = get()
    const pts = [0, s.cursor, ...s.doc.markers.map((m) => m.time)]
    for (const r of s.doc.regions) pts.push(r.start, r.end)
    if (s.timeSel) pts.push(s.timeSel.start, s.timeSel.end)
    for (const e of s.doc.events) if (!exclude.has(e.id)) pts.push(e.start, e.start + e.length)
    return pts
  }

  const snapDelta = (cands: number[], pts: number[]) => {
    const p = get().pxPerSec
    let best: { d: number; at: number } | null = null
    for (const c of cands)
      for (const pt of pts) {
        const d = pt - c
        if (Math.abs(d) * p <= SNAP_PX && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, at: pt }
      }
    return best
  }

  // ------------------------------------------------------------ перетаскивание событий

  /** Соседний клип вплотную к краю (на той же дорожке, зазор меньше полукадра): пара «левый — правый» для roll. */
  const rollRef = useRef<{ left: TLEvent; right: TLEvent } | null>(null)
  const rollNeighbor = (e: TLEvent, side: DragMode) => {
    const s = get()
    const gap = 0.5 / s.project.fps
    const same = s.doc.events.filter((x) => x.trackId === e.trackId && x.id !== e.id)
    if (side === 'trim-end') {
      const r = same.find((x) => Math.abs(x.start - (e.start + e.length)) < gap)
      return r ? { left: e, right: r } : null
    }
    const l = same.find((x) => Math.abs(x.start + x.length - e.start) < gap)
    return l ? { left: l, right: e } : null
  }

  const startEventDrag = (mode: DragMode, e0: TLEvent, down: React.PointerEvent, t0: number) => {
    const s = get()
    const startDoc = s.doc
    const tracks = startDoc.tracks
    const ti0 = tracks.findIndex((t) => t.id === e0.trackId)
    const frame = 1 / s.project.fps
    let ids: Set<string>
    if (mode === 'move') ids = new Set(expandGroups(s.selectedIds.includes(e0.id) ? s.selectedIds : [e0.id]))
    else if (mode === 'slip' || mode === 'slide' || mode === 'stretch') ids = new Set([e0.id])
    else {
      // обрезка затрагивает и события группы с тем же краем
      const edge = (x: TLEvent) => (mode === 'trim-start' ? x.start : x.start + x.length)
      ids = new Set(
        expandGroups([e0.id]).filter((id) => {
          const x = startDoc.events.find((y) => y.id === id)!
          return mode.startsWith('fade') ? id === e0.id : Math.abs(edge(x) - edge(e0)) < 1e-6
        }),
      )
    }
    // roll: пара клипов, между которыми двигается стык
    const rollPair = mode === 'roll' ? rollRef.current : null
    const pts = snapPoints(mode === 'roll' && rollPair ? new Set([rollPair.left.id, rollPair.right.id]) : ids)
    let moved = false
    let newTrack: NewTrackWhere | null = null
    beginGesture()

    const onMove = (pe: PointerEvent) => {
      if (!moved && Math.abs(pe.clientX - down.clientX) < 3 && Math.abs(pe.clientY - down.clientY) < 3) return
      moved = true
      const st = get()
      const snapOn = st.snap !== pe.shiftKey
      let dt = timeAt(pe.clientX) - t0
      let snapAt: number | null = null

      if (mode === 'move') {
        const evs = startDoc.events.filter((x) => ids.has(x.id))
        const minStart = Math.min(...evs.map((x) => x.start))
        dt = Math.max(dt, -minStart)
        dt = q(minStart + dt) - minStart
        if (snapOn) {
          const b = snapDelta(evs.flatMap((x) => [x.start + dt, x.start + x.length + dt]), pts)
          if (b) {
            dt = Math.max(-minStart, dt + b.d)
            snapAt = b.at
          }
        }
        const ti = trackAt(pe.clientY)
        // выше первой / ниже последней дорожки — после отпускания будет создана новая дорожка
        newTrack = newTrackZone(pe.clientY)
        setNewTrackHint(newTrack)
        let dTrack = ti >= 0 && !newTrack ? ti - ti0 : 0
        const idx = (x: TLEvent) => tracks.findIndex((t) => t.id === x.trackId)
        const same = evs.filter((x) => x.kind === e0.kind)
        if (dTrack && !same.every((x) => tracks[idx(x) + dTrack]?.kind === x.kind)) dTrack = 0
        liveUpdate(() => ({
          ...startDoc,
          events: startDoc.events.map((x) =>
            ids.has(x.id)
              ? {
                  ...x,
                  start: x.start + dt,
                  trackId: dTrack && x.kind === e0.kind ? tracks[idx(x) + dTrack].id : x.trackId,
                }
              : x,
          ),
        }))
      } else if (mode === 'slip') {
        // содержимое сдвигается под неподвижным событием: тянем вправо — показываем более раннюю часть
        const r = rateOf(e0)
        const limit = sourceLimit(e0)
        let off = e0.offset - q(dt) * r
        off = Math.max(0, Number.isFinite(limit) ? Math.min(off, limit - e0.length * r) : off)
        liveUpdate(() => ({ ...startDoc, events: startDoc.events.map((x) => (x.id === e0.id ? { ...x, offset: off } : x)) }))
      } else if (mode === 'slide') {
        // событие едет по дорожке, соседи справа и слева подрезаются, чтобы не было дыр
        const same = startDoc.events.filter((x) => x.trackId === e0.trackId && x.id !== e0.id)
        const prev = same.find((x) => Math.abs(x.start + x.length - e0.start) < 1e-6)
        const next = same.find((x) => Math.abs(x.start - (e0.start + e0.length)) < 1e-6)
        let d = q(e0.start + dt) - e0.start
        d = Math.max(d, -e0.start)
        if (prev) {
          d = Math.max(d, frame - prev.length)
          const lim = sourceLimit(prev)
          if (Number.isFinite(lim)) d = Math.min(d, (lim - prev.offset) / rateOf(prev) - prev.length)
        }
        if (next) {
          d = Math.min(d, next.length - frame)
          if (Number.isFinite(sourceLimit(next))) d = Math.max(d, -next.offset / rateOf(next))
        }
        liveUpdate(() => ({
          ...startDoc,
          events: startDoc.events.map((x) => {
            if (x.id === e0.id) return { ...x, start: x.start + d }
            if (prev && x.id === prev.id) return { ...x, length: x.length + d }
            if (next && x.id === next.id) return { ...x, start: x.start + d, length: x.length - d, offset: x.offset + d * rateOf(x) }
            return x
          }),
        }))
      } else if (mode === 'stretch') {
        // растяжение: тот же фрагмент исходника на новую длину → меняется скорость (0,1×–16×)
        const r0 = rateOf(e0)
        const span = e0.length * r0
        let len = Math.max(frame, q(e0.start + e0.length + dt) - e0.start)
        const rate = Math.min(16, Math.max(0.1, span / len))
        len = span / rate
        liveUpdate(() => ({
          ...startDoc,
          events: startDoc.events.map((x) => (x.id === e0.id ? { ...x, length: len, rate, fadeOut: Math.min(x.fadeOut, len) } : x)),
        }))
      } else if (mode === 'roll') {
        // стык двух клипов: левый удлиняется/укорачивается с конца, правый — с начала
        const n = rollPair!
        const left = n.left
        const right = n.right
        const cut0 = left.start + left.length
        dt = q(cut0 + dt) - cut0
        if (snapOn) {
          const b = snapDelta([cut0 + dt], pts)
          if (b) {
            dt += b.d
            snapAt = b.at
          }
        }
        // пределы: каждый клип не короче кадра и не дальше границ своего исходника
        let lo = Math.max(frame - left.length, -(right.offset / rateOf(right)))
        let hi = right.length - frame
        const ll = sourceLimit(left)
        if (Number.isFinite(ll)) hi = Math.min(hi, (ll - left.offset) / rateOf(left) - left.length)
        if (!Number.isFinite(sourceLimit(right))) lo = Math.max(frame - left.length, -right.start)
        const d = Math.max(lo, Math.min(hi, dt))
        liveUpdate(() => ({
          ...startDoc,
          events: startDoc.events.map((x) =>
            x.id === left.id
              ? { ...x, length: x.length + d, fadeOut: Math.min(x.fadeOut, x.length + d) }
              : x.id === right.id
                ? { ...x, start: x.start + d, length: x.length - d, offset: x.offset + d * rateOf(x), fadeIn: Math.min(x.fadeIn, x.length - d) }
                : x,
          ),
        }))
      } else if (mode === 'trim-start' || mode === 'trim-end') {
        const edge0 = mode === 'trim-start' ? e0.start : e0.start + e0.length
        dt = q(edge0 + dt) - edge0
        if (snapOn) {
          const b = snapDelta([edge0 + dt], pts)
          if (b) {
            dt += b.d
            snapAt = b.at
          }
        }
        const ripple = st.autoRipple && mode === 'trim-end'
        let rippleDelta = 0
        const events = startDoc.events.map((x) => {
          if (!ids.has(x.id)) return x
          const limit = sourceLimit(x)
          if (mode === 'trim-start') {
            let d = Math.min(dt, x.length - frame)
            d = Math.max(d, -x.start)
            if (Number.isFinite(limit)) d = Math.max(d, -x.offset / rateOf(x))
            return { ...x, start: x.start + d, length: x.length - d, offset: x.offset + d * rateOf(x), fadeIn: Math.min(x.fadeIn, x.length - d) }
          }
          let d = Math.max(dt, frame - x.length)
          if (Number.isFinite(limit)) d = Math.min(d, (limit - x.offset) / rateOf(x) - x.length)
          rippleDelta = d
          return { ...x, length: x.length + d, fadeOut: Math.min(x.fadeOut, x.length + d) }
        })
        const tracksHit = new Set(startDoc.events.filter((x) => ids.has(x.id)).map((x) => x.trackId))
        const oldEnd = e0.start + e0.length
        liveUpdate(() => ({
          ...startDoc,
          events: ripple
            ? events.map((x) =>
                !ids.has(x.id) && tracksHit.has(x.trackId) && x.start >= oldEnd - 1e-6 ? { ...x, start: x.start + rippleDelta } : x,
              )
            : events,
        }))
      } else {
        const t = q(timeAt(pe.clientX))
        liveUpdate(() => ({
          ...startDoc,
          events: startDoc.events.map((x) => {
            if (x.id !== e0.id) return x
            if (mode === 'fade-in') return { ...x, fadeIn: Math.max(0, Math.min(x.length - x.fadeOut, t - x.start)) }
            return { ...x, fadeOut: Math.max(0, Math.min(x.length - x.fadeIn, x.start + x.length - t)) }
          }),
        }))
      }
      setSnapT(snapAt)
    }

    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setSnapT(null)
      setNewTrackHint(null)
      if (moved && mode === 'move' && newTrack) {
        const where = newTrack
        liveUpdate((d) => {
          const r = insertTrackDoc(d, e0.kind, where)
          return { ...r.doc, events: r.doc.events.map((x) => (ids.has(x.id) && x.kind === e0.kind ? { ...x, trackId: r.id } : x)) }
        })
        useEditor.setState({ selectedTrackId: get().doc.tracks.find((t) => get().doc.events.some((x) => x.id === e0.id && x.trackId === t.id))?.id ?? null })
      }
      // для post-edit ripple (F): запоминаем, насколько сдвинулся конец события
      if (moved && (mode === 'trim-end' || mode === 'stretch')) {
        const now = get().doc.events.find((x) => x.id === e0.id)
        if (now) recordEdit([e0.trackId], e0.start + e0.length, now.start + now.length - (e0.start + e0.length))
      }
      const labels: Record<DragMode, string> = {
        move: 'Перемещение',
        slip: 'Slip (сдвиг содержимого)',
        slide: 'Slide (сдвиг с соседями)',
        stretch: 'Растяжение (скорость)',
        roll: 'Roll (сдвиг стыка)',
        'trim-start': 'Обрезка начала',
        'trim-end': 'Обрезка конца',
        'fade-in': 'Фейд на входе',
        'fade-out': 'Фейд на выходе',
      }
      endGesture(labels[mode])
      if (!moved && mode === 'move') setCursor(t0)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // ------------------------------------------------------------ выделение времени

  const startTimeSel = (down: React.PointerEvent, anchor: number, extend: boolean) => {
    let moved = false
    const onMove = (pe: PointerEvent) => {
      if (!moved && Math.abs(pe.clientX - down.clientX) < 3) return
      moved = true
      const t = Math.max(0, timeAt(pe.clientX))
      setTimeSel(anchor, t)
      setCursor(t, { keepSel: true })
    }
    const onUp = (pe: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      if (!moved) {
        if (extend) setTimeSel(anchor, Math.max(0, timeAt(pe.clientX)))
        else setTimeSel(null)
        setCursor(Math.max(0, timeAt(pe.clientX)), { keepSel: extend })
      } else {
        const sel = get().timeSel
        if (sel) setCursor(sel.start, { keepSel: true })
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // ------------------------------------------------------------ обработчики

  const onLanesDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0) return
    const s = get()
    useEditor.setState({ focusedArea: 'timeline' })
    const t = Math.max(0, timeAt(ev.clientX))
    const ti = trackAt(ev.clientY)
    const target = (ev.target as HTMLElement).closest<HTMLElement>('[data-event-id]')

    if (!target) {
      if (ti >= 0) useEditor.setState({ selectedTrackId: s.doc.tracks[ti].id })
      if (!isMod(ev) && !ev.shiftKey) selectEvents([])
      const anchor = ev.shiftKey ? (s.timeSel ? s.timeSel.start : s.cursor) : t
      startTimeSel(ev, anchor, ev.shiftKey)
      return
    }

    const id = target.dataset.eventId!
    const e = s.doc.events.find((x) => x.id === id)!
    const r = target.getBoundingClientRect()
    const lx = ev.clientX - r.left
    const ly = ev.clientY - r.top
    const p = s.pxPerSec
    let mode: DragMode = 'move'
    if (ly < 9 && lx < r.width / 2 && Math.abs(lx - e.fadeIn * p) < 9) mode = 'fade-in'
    else if (ly < 9 && lx >= r.width / 2 && Math.abs(r.width - lx - e.fadeOut * p) < 9) mode = 'fade-out'
    else if (lx < EDGE_PX && r.width > EDGE_PX * 3) mode = 'trim-start'
    else if (lx > r.width - EDGE_PX && r.width > EDGE_PX * 3) mode = 'trim-end'
    // модификаторы как в событийном монтаже: ⌥ — slip, ⌘⌥ — slide, ⌘ + конец события — растяжение
    if (mode === 'move' && ev.altKey) mode = isMod(ev) ? 'slide' : 'slip'
    else if (mode === 'trim-end' && isMod(ev) && !ev.altKey) mode = 'stretch'
    // ⌥ на краю, к которому вплотную примыкает соседний клип, — roll: стык двигается, общая длина та же
    else if ((mode === 'trim-start' || mode === 'trim-end') && ev.altKey && (rollRef.current = rollNeighbor(e, mode))) mode = 'roll'
    const special = mode === 'slip' || mode === 'slide' || mode === 'stretch' || mode === 'roll'

    useEditor.setState({ selectedTrackId: e.trackId })
    if (special) selectEvents([id])
    else if (isMod(ev)) {
      selectEvents([id], 'toggle')
      if (!get().selectedIds.includes(id)) return
    } else if (ev.shiftKey) selectEvents([id], 'add')
    else if (!s.selectedIds.includes(id)) selectEvents([id])
    startEventDrag(mode, e, ev, t)
  }

  const onLanesMove = (ev: React.PointerEvent) => {
    if (ev.buttons) return
    const target = (ev.target as HTMLElement).closest<HTMLElement>('[data-event-id]')
    const el = ev.currentTarget as HTMLElement
    if (!target) {
      el.style.cursor = 'default'
      return
    }
    const r = target.getBoundingClientRect()
    const lx = ev.clientX - r.left
    const ly = ev.clientY - r.top
    const e = get().doc.events.find((x) => x.id === target.dataset.eventId)
    const p = get().pxPerSec
    let c = 'default'
    if (e && ly < 9 && (Math.abs(lx - e.fadeIn * p) < 9 || Math.abs(r.width - lx - e.fadeOut * p) < 9)) c = 'ns-resize'
    else if (r.width > EDGE_PX * 3 && (lx < EDGE_PX || lx > r.width - EDGE_PX)) c = 'ew-resize'
    el.style.cursor = c
  }

  const onRulerDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0) return
    setCursor(Math.max(0, timeAt(ev.clientX)))
    const move = (pe: PointerEvent) => setCursor(Math.max(0, timeAt(pe.clientX)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const onMarkerBarDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0) return
    startTimeSel(ev, Math.max(0, timeAt(ev.clientX)), false)
  }

  // ------------------------------------------------------------ drag & drop

  const accepts = (dt: DataTransfer) => [...Object.values(DND), 'Files', 'text/plain'].some((t) => dt.types.includes(t))

  /** id медиа из «Медиа проекта»: основной канал или запасной text/plain (WebKit может отбросить свой тип). */
  const mediaIdFrom = (dt: DataTransfer) => {
    const id = dt.getData(DND.media)
    if (id) return id
    const txt = dt.getData('text/plain')
    return txt.startsWith('jc-media:') ? txt.slice(9) : ''
  }

  /** Поставить медиа на таймлайн; если файл ещё анализируется — дождаться. */
  const placeWhenReady = async (id: string, at: number, trackId: string | null) => {
    const status = await waitMediaReady(id)
    const m = get().media.find((x) => x.id === id)
    if (status !== 'ready' || !m) {
      log('drop: медиа не готово', { id, status, name: m?.name, error: m?.error })
      toast.error(`Не удалось добавить «${m?.name ?? 'файл'}»`, { description: m?.error ?? 'файл ещё не готов или не поддерживается' })
      return 0
    }
    placeMedia(id, at, trackId)
    log('drop: размещено', { name: m.name, kind: m.kind, at: +at.toFixed(2), trackId, events: get().doc.events.length })
    return m.kind === 'image' ? 5 : m.duration
  }

  const onDrop = async (ev: React.DragEvent) => {
    ev.preventDefault()
    const dt = ev.dataTransfer
    const t = Math.max(0, timeAt(ev.clientX))
    const ti = trackAt(ev.clientY)
    const trackId = ti >= 0 ? get().doc.tracks[ti].id : newTrackZone(ev.clientY)
    setNewTrackHint(null)
    const evEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-event-id]')
    const target = evEl ? get().doc.events.find((x) => x.id === evEl.dataset.eventId) : undefined

    const mediaId = mediaIdFrom(dt)
    log('drop', { types: [...dt.types], files: dt.files.length, mediaId, t: +t.toFixed(2), trackId, onEvent: !!target })

    if (mediaId) await placeWhenReady(mediaId, t, trackId)
    else if (dt.types.includes(DND.generator)) {
      const g = JSON.parse(dt.getData(DND.generator))
      placeGenerator(g.gen, g.label, t, trackId)
    } else if (dt.types.includes(DND.fx)) {
      if (target) addFx(expandGroups([target.id]).filter((id) => get().doc.events.find((x) => x.id === id)?.kind === 'video'), dt.getData(DND.fx) as FxType)
    } else if (dt.types.includes(DND.transition)) {
      if (target) setTransition(target.id, t - target.start < target.length / 2 ? 'in' : 'out', dt.getData(DND.transition) as TransitionType)
    } else if (dt.files.length) {
      const ids = await importDropped([...dt.files])
      log('drop: из Finder', { files: [...dt.files].map((f) => f.name), imported: ids.length })
      let at = t
      for (const id of ids) at += await placeWhenReady(id, at, trackId)
    }
  }

  // ------------------------------------------------------------ контекстное меню

  const ctx = ctxEvent ? doc.events.find((e) => e.id === ctxEvent) : undefined
  const onContextMenu = (ev: React.MouseEvent) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-event-id]')
    const id = el?.dataset.eventId ?? null
    setCtxEvent(id)
    if (id && !get().selectedIds.includes(id)) selectEvents([id])
    if (!id) setCursor(Math.max(0, timeAt(ev.clientX)))
  }

  // ------------------------------------------------------------ разметка

  const rows = doc.tracks.map((track) => {
    const evs = byTrack.get(track.id) ?? []
    return (
      <div key={track.id} className="flex" style={{ height: track.height }}>
        <div
          className={
            track.kind === 'video'
              ? 'relative border-b border-black/40 bg-[oklch(0.205_0.005_265)]'
              : 'relative border-b border-black/40 bg-[oklch(0.195_0.005_200)]'
          }
          style={{ width: contentW }}
        >
          {/* рисуются только события в видимой области (± экран запаса) — тысячи событий не тормозят прокрутку */}
          {evs.filter((e) => (e.start + e.length) * pps >= view.left - laneW && e.start * pps <= view.left + 2 * laneW).map((e) => (
            <EventView
              key={e.id}
              e={e}
              track={track}
              media={e.mediaId ? mediaMap.get(e.mediaId) : undefined}
              pps={pps}
              selected={selSet.has(e.id)}
              fades={effectiveFades(e, evs, autoXf)}
              viewLeft={view.left}
              viewRight={view.left + laneW}
            />
          ))}
          <EnvelopeLayer track={track} pps={pps} width={contentW} />
          <RecordingLane trackId={track.id} pps={pps} height={track.height} />
        </div>
      </div>
    )
  })

  return (
    <div className="flex h-full flex-col bg-background">
      <NestBar />
      <div className="flex min-h-0 flex-1">
      {/* колонка заголовков: своя вертикальная прокрутка синхронизирована с дорожками, по горизонтали не двигается */}
      <div className="flex shrink-0 flex-col border-r border-black/50" style={{ width: HEADER_W }}>
        <div className="border-b border-black/50">
          <CornerTime />
        </div>
        <div
          ref={headerCol}
          className="min-h-0 flex-1 overflow-hidden bg-[oklch(0.215_0.005_265)]"
          onWheel={(e) => {
            if (scroller.current && !e.shiftKey) scroller.current.scrollTop += e.deltaY
          }}
        >
          {doc.tracks.map((track, i) => (
            <TrackHeader key={track.id} track={track} index={i} />
          ))}
          <div style={{ minHeight: 160 }}>
            {doc.tracks.length === 0 && (
              <p className="p-3 text-[11px] text-muted-foreground">
                Перетащите медиа сюда или нажмите {shortcutOf('tr.video')} / {shortcutOf('tr.audio')}, чтобы добавить
                дорожку.
              </p>
            )}
          </div>
        </div>
      </div>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            ref={scroller}
            className="relative min-h-0 flex-1 overflow-auto"
            onDragOver={(e) => {
              if (accepts(e.dataTransfer)) {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'copy'
                const fx = e.dataTransfer.types.includes(DND.fx) || e.dataTransfer.types.includes(DND.transition)
                const z = fx ? null : newTrackZone(e.clientY)
                if (z !== newTrackHint) setNewTrackHint(z)
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) setNewTrackHint(null)
            }}
            onDrop={onDrop}
            onContextMenu={onContextMenu}
          >
            <div ref={content} className="relative" style={{ width: contentW, minHeight: '100%' }}>
              {/* верхняя строка: таймкод + линейка */}
              <div className="sticky top-0 z-20 flex border-b border-black/50">
                <Ruler
                  width={contentW}
                  pps={pps}
                  viewLeft={view.left}
                  viewRight={view.left + laneW}
                  onRulerDown={onRulerDown}
                  onMarkerBarDown={onMarkerBarDown}
                />
              </div>

              <div onPointerDown={onLanesDown} onPointerMove={onLanesMove}>
                {rows}
                {/* пустая область под дорожками */}
                <div style={{ minHeight: 120, width: contentW }} />
              </div>

              {/* оверлеи поверх дорожек */}
              <div
                className="pointer-events-none absolute z-[15]"
                style={{ left: 0, width: contentW, top: RULER_H, height: Math.max(tracksH, 0) }}
              >
                <TimeSelOverlay pps={pps} />
                <MarkerLines pps={pps} />
                {snapT !== null && <div className="absolute inset-y-0 w-px bg-sky-300" style={{ left: snapT * pps }} />}
              </div>
              {newTrackHint && (
                <div
                  className="pointer-events-none absolute right-0 z-[22] flex items-center"
                  style={{ left: 0, top: newTrackHint === 'new:top' ? RULER_H : RULER_H + tracksH, transform: 'translateY(-50%)' }}
                >
                  <div className="h-0.5 flex-1 bg-primary shadow-[0_0_8px_var(--color-primary)]" />
                  <span className="sticky right-2 ml-2 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground">
                    Новая дорожка
                  </span>
                </div>
              )}
              <CursorLine pps={pps} height={RULER_H + tracksH} viewLeft={view.left} />
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-64">
          {ctx ? (
            <>
              <CtxItem cmd="edit.cut" />
              <CtxItem cmd="edit.copy" />
              <CtxItem cmd="edit.delete" />
              <ContextMenuSeparator />
              <CtxItem cmd="ev.props" />
              <CtxItem cmd="ev.split" />
              <CtxItem cmd="ev.trimStart" />
              <CtxItem cmd="ev.trimEnd" />
              <ContextMenuSeparator />
              <CtxItem cmd="ev.group" />
              <CtxItem cmd="ev.ungroup" />
              <CtxItem cmd="ev.nest" />
              {ctx.nestId && (
                <>
                  <CtxItem cmd="ev.enterNest" />
                  <CtxItem cmd="ev.expandNest" />
                </>
              )}
              <ContextMenuSeparator />
              {ctx.kind === 'audio' && <CtxItem cmd="audio.normalize" />}
              <CtxItem cmd="ev.autosubs" />
              <CtxItem cmd="mc.sync" />
              <CtxItem cmd="mc.create" />
              {(ctx.takes?.length ?? 0) > 1 && (
                <ContextMenuSub>
                  <ContextMenuSubTrigger>Ракурс / дубль</ContextMenuSubTrigger>
                  <ContextMenuSubContent>
                    {ctx.takes!.map((tk, i) => (
                      <ContextMenuCheckboxItem
                        key={i}
                        checked={(ctx.takeIndex ?? 0) === i}
                        onCheckedChange={() =>
                          updateEvents(
                            [ctx.id],
                            (x) => ({ ...x, takeIndex: i, mediaId: tk.mediaId, offset: tk.offset + (x.start - tk.start), name: `Мультикамера: ${tk.name}` }),
                            `Ракурс ${i + 1}`,
                          )
                        }
                      >
                        {i + 1}. {tk.name}
                      </ContextMenuCheckboxItem>
                    ))}
                  </ContextMenuSubContent>
                </ContextMenuSub>
              )}
              <ContextMenuCheckboxItem
                checked={ctx.mute}
                onCheckedChange={(v) => updateEvents(get().selectedIds, (e) => ({ ...e, mute: !!v }), 'Заглушить событие')}
              >
                Отключить событие
              </ContextMenuCheckboxItem>
              {(['in', 'out'] as const).map((edge) => (
                <ContextMenuSub key={edge}>
                  <ContextMenuSubTrigger>{edge === 'in' ? 'Кривая появления' : 'Кривая затухания'}</ContextMenuSubTrigger>
                  <ContextMenuSubContent>
                    {FADE_CURVES.map((c) => (
                      <ContextMenuCheckboxItem
                        key={c.id}
                        checked={((edge === 'in' ? ctx.fadeInCurve : ctx.fadeOutCurve) ?? 'linear') === c.id}
                        onCheckedChange={() =>
                          updateEvents(
                            get().selectedIds,
                            (e) => (edge === 'in' ? { ...e, fadeInCurve: c.id } : { ...e, fadeOutCurve: c.id }),
                            'Кривая фейда',
                          )
                        }
                      >
                        {c.label}
                      </ContextMenuCheckboxItem>
                    ))}
                  </ContextMenuSubContent>
                </ContextMenuSub>
              ))}
              {ctx.kind === 'video' && (
                <>
                  <CtxItem cmd="ev.panCrop" />
                  <ContextMenuItem onSelect={() => useEditor.setState({ fxTarget: ctx.id })}>Эффекты события…</ContextMenuItem>
                  <CtxItem cmd="ev.stabilize" />
                  <ContextMenuCheckboxItem
                    checked={!!ctx.reverse}
                    onCheckedChange={(v) => updateEvents(get().selectedIds, (e) => ({ ...e, reverse: !!v }), v ? 'Обратное воспроизведение' : 'Обычное воспроизведение')}
                  >
                    Обратное воспроизведение
                  </ContextMenuCheckboxItem>
                  <ContextMenuItem onSelect={() => useEditor.setState({ speedTarget: ctx.id })}>Кривая скорости…</ContextMenuItem>
                  <ContextMenuSub>
                    <ContextMenuSubTrigger>Переход на входе</ContextMenuSubTrigger>
                    <ContextMenuSubContent>
                      {TRANSITIONS.map((t) => (
                        <ContextMenuItem key={t.type} onSelect={() => setTransition(ctx.id, 'in', t.type)}>
                          {t.label}
                        </ContextMenuItem>
                      ))}
                    </ContextMenuSubContent>
                  </ContextMenuSub>
                  <ContextMenuSub>
                    <ContextMenuSubTrigger>Переход на выходе</ContextMenuSubTrigger>
                    <ContextMenuSubContent>
                      {TRANSITIONS.map((t) => (
                        <ContextMenuItem key={t.type} onSelect={() => setTransition(ctx.id, 'out', t.type)}>
                          {t.label}
                        </ContextMenuItem>
                      ))}
                    </ContextMenuSubContent>
                  </ContextMenuSub>
                  <ContextMenuItem
                    disabled={!ctx.fx.length}
                    onSelect={() => updateEvents([ctx.id], (e) => ({ ...e, fx: [] }), 'Удаление эффектов')}
                  >
                    Удалить все эффекты
                  </ContextMenuItem>
                </>
              )}
              <ContextMenuItem
                onSelect={() => updateEvents([ctx.id], (e) => ({ ...e, fadeIn: 0, fadeOut: 0 }), 'Сброс фейдов')}
              >
                Убрать фейды
              </ContextMenuItem>
            </>
          ) : (
            <>
              <CtxItem cmd="edit.paste" />
              <ContextMenuSeparator />
              <ContextMenuItem onSelect={() => insertTrack('video')}>
                Вставить видеодорожку<ContextMenuShortcut>{shortcutOf('tr.video')}</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem onSelect={() => insertTrack('audio')}>
                Вставить аудиодорожку<ContextMenuShortcut>{shortcutOf('tr.audio')}</ContextMenuShortcut>
              </ContextMenuItem>
              <ContextMenuItem onSelect={insertMarker}>
                Вставить маркер<ContextMenuShortcut>{shortcutOf('mk.marker')}</ContextMenuShortcut>
              </ContextMenuItem>
              <CtxItem cmd="mk.region" />
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      </div>
      <TimelineToolbar />
    </div>
  )
}

function CtxItem({ cmd }: { cmd: string }) {
  const c = commandById(cmd)
  return (
    <ContextMenuItem onSelect={() => c.run()}>
      {c.label}
      <ContextMenuShortcut>{shortcutOf(cmd)}</ContextMenuShortcut>
    </ContextMenuItem>
  )
}

function CornerTime() {
  const cursor = useEditor((s) => s.cursor)
  const fps = useEditor((s) => s.project.fps)
  const sel = useEditor((s) => s.timeSel)
  return (
    <div
      className="sticky left-0 z-30 flex shrink-0 flex-col justify-center border-r border-black/50 bg-[oklch(0.215_0.005_265)] px-3"
      style={{ width: HEADER_W, height: RULER_H }}
    >
      <span className="font-tc text-[19px] leading-none font-medium text-sky-300">{formatTimecode(cursor, fps)}</span>
      {sel && (
        <span className="font-tc mt-0.5 text-[10px] leading-none text-muted-foreground">
          выд. {formatTimecode(sel.end - sel.start, fps)}
        </span>
      )}
    </div>
  )
}

function CursorLine({ pps, height, viewLeft }: { pps: number; height: number; viewLeft: number }) {
  const cursor = useEditor((s) => s.cursor)
  const playing = useEditor((s) => s.playing)
  // курсор, ушедший под заголовки дорожек, не рисуем
  if (cursor * pps < viewLeft - 1) return null
  return (
    <div
      className="pointer-events-none absolute top-0 z-[21]"
      style={{ left: cursor * pps, height: Math.max(height, RULER_H) }}
    >
      <div className={playing ? 'absolute inset-y-0 w-px bg-white' : 'absolute inset-y-0 w-px bg-white/85'} />
      <div
        className="absolute -left-[5px] border-x-[5.5px] border-t-[7px] border-x-transparent border-t-white"
        style={{ top: RULER_H - 26 }}
      />
    </div>
  )
}

function TimeSelOverlay({ pps }: { pps: number }) {
  const sel = useEditor((s) => s.timeSel)
  if (!sel) return null
  return (
    <div
      className="absolute inset-y-0 border-x border-white/40 bg-white/12"
      style={{ left: sel.start * pps, width: (sel.end - sel.start) * pps }}
    />
  )
}

function MarkerLines({ pps }: { pps: number }) {
  const markers = useEditor((s) => s.doc.markers)
  return (
    <>
      {markers.map((m) => (
        <div key={m.id} className="absolute inset-y-0 border-l border-dashed border-orange-400/60" style={{ left: m.time * pps }} />
      ))}
    </>
  )
}

/** Полоса «вы внутри вложенного таймлайна» с возвратом и индикатор режима мультикамеры. */
function NestBar() {
  const stack = useEditor((s) => s.nestStack)
  const mc = useEditor((s) => s.multicamMode)
  if (!stack.length && !mc) return null
  return (
    <div className="flex h-6 shrink-0 items-center gap-1.5 border-b bg-primary/10 px-2 text-[11px]">
      {stack.length > 0 && (
        <>
          <button className="rounded bg-primary px-1.5 py-px font-medium text-primary-foreground hover:bg-primary/85" onClick={exitNest}>
            ← Назад
          </button>
          <span className="text-muted-foreground">Основной проект</span>
          {stack.map((f) => (
            <span key={f.eventId} className="text-foreground">
              › {f.name}
            </span>
          ))}
          <span className="ml-2 text-muted-foreground">правка вложенного таймлайна — изменения видны в основном проекте</span>
        </>
      )}
      {mc && (
        <span className="ml-auto flex items-center gap-1.5 text-sky-300">
          Режим мультикамеры: клавиши 1–9 выбирают ракурс (при воспроизведении — разрез)
          <button className="rounded border border-sky-300/40 px-1 hover:bg-sky-300/10" onClick={() => useEditor.setState({ multicamMode: false })}>
            Выйти
          </button>
        </span>
      )}
    </div>
  )
}
