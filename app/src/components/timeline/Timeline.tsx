import { useShortcutChanges } from '@/lib/hotkeys'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { importDropped } from '@/engine/media'
import { toast } from 'sonner'
import { draggedMedia, libraryEntries } from '@/lib/library'
import { log, waitMediaReady } from '@/lib/log'
import { DND, TRANSITIONS } from '@/lib/dnd'
import { extension, sliceEvent } from '@/lib/clipTime'
import { cutEdges, moveEdges, slideEdges, slipEvents, stretchEvents } from '@/lib/linkedEdit'
import { eventsByTrack } from '@/lib/trackEvents'
import { changeControl, clamp, HEADER_H, levelAt, levelPosition, levelText } from '@/lib/eventControls'
import { effectiveFades, FADE_CURVES, fadePath } from '@/lib/fades'
import { commandById, isMac, shortcutOf } from '@/lib/hotkeys'
import { formatTimecode } from '@/lib/time'
import {
  addFx,
  beginGesture,
  cancelGesture,
  endGesture,
  expandGroups,
  exitNest,
  insertMarker,
  insertTrack,
  insertTrackDoc,
  liveUpdate,
  placeGenerator,
  placeSequence,
  projectEnd,
  q,
  rateOf,
  recordEdit,
  ripple,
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
import { LaneGrid, Ruler } from './Ruler'
import { rulerHeight } from './rulerMath'
import { runTool, type DragBox } from './toolGestures'
import { ZOOM_MIN, ZOOM_MAX } from '@/store/editor'
import { watchPointer } from '@/lib/pointer'
import { HEADER_W, TrackHeader } from './TrackHeader'
import { TimelineToolbar } from './TimelineToolbar'

const get = useEditor.getState

async function placeWhenReady(ids:string[], at:number, trackId:string|null) {
  const {sessionId,media,doc,nestStack} = get()
  const entries = libraryEntries(media,doc.library)
  const statuses=await Promise.all(ids.map(id=>waitMediaReady(entries.get(id)?.item.id??id)))
  if(get().sessionId!==sessionId || get().nestStack!==nestStack) return
  const ready=ids.filter((_,i)=>statuses[i]==='ready')
  if(ready.length!==ids.length){
    const missing=ids.filter((_,i)=>statuses[i]!=='ready')
    toast.error('Не удалось добавить файлы · '+missing.length,{description:missing.slice(0,3).map(id=>entries.get(id)?.name??'').join(', ')})
  }
  if(ready.length)placeSequence(ready,at,trackId)
}
const SNAP_PX = 8
const isMod = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey)

/** move, обрезка, фейды; slip — содержимое внутри события (⌥), slide — событие с подрезкой соседей (⌘⌥),
 *  stretch — растяжение конца с изменением скорости (⌘). */
type DragMode = 'move' | 'trim-start' | 'trim-end' | 'fade-in' | 'fade-out' | 'slip' | 'slide' | 'stretch' | 'roll' | 'level'

function pointerMode(ev:React.PointerEvent, target:HTMLElement):DragMode {
  const control = (ev.target as Element).closest<HTMLElement>('[data-edit-mode]')?.dataset.editMode
  if (control === 'fade-in' || control === 'fade-out' || control === 'level') return control
  const r = target.getBoundingClientRect()
  const x = ev.clientX - r.left
  const edge = Math.min(EDGE_PX, r.width / 4)
  if (r.width >= 8 && x < edge) return 'trim-start'
  if (r.width >= 8 && x > r.width - edge) return 'trim-end'
  return 'move'
}

export function Timeline() {
  useShortcutChanges()
  const doc = useEditor((s) => s.doc)
  const rulerH = rulerHeight(doc)
  const tool=useEditor(s=>s.editTool)
  const [box,setBox]=useState<DragBox|null>(null)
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
  const [ctxFade,setCtxFade]=useState<"fade-in"|"fade-out"|null>(null)
  const [ctxEvent, setCtxEvent] = useState<string | null>(null)
  const zoomAnchor = useRef<{ t: number; offset: number } | null>(null)
  const prevPps = useRef(pps)

  const laneW = Math.max(100, view.width)
  const end = projectEnd(doc)
  const contentW = Math.ceil(Math.max(laneW, (end + Math.max(30, (laneW / pps) * 0.5)) * pps))
  const tracksH = doc.tracks.reduce((a, t) => a + t.height, 0)
  const selSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const mediaMap = useMemo(() => new Map(media.map((m) => [m.id, m])), [media])
  const byTrack = useMemo(() => eventsByTrack(doc.events), [doc.events])
  const [hint, setHint] = useState<{x:number; y:number; label:string; value:string} | null>(null)
  const pending = useRef<(() => void) | null>(null)
  useEffect(() => () => pending.current?.(), [])

  // ------------------------------------------------------------ координаты

  const timeAt = useCallback((clientX: number) => {
    const r = content.current!.getBoundingClientRect()
    return (clientX - r.left) / get().pxPerSec
  }, [])

  const trackAt = useCallback((clientY: number) => {
    const r = content.current!.getBoundingClientRect()
    let y = clientY - r.top - rulerHeight(get().doc)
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
    const y = clientY - r.top - rulerHeight(get().doc)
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

    const setRange = (scale:number,t:number,offset:number)=>{
      const pxPerSec = clamp(scale,ZOOM_MIN,ZOOM_MAX)
      if(pxPerSec===get().pxPerSec){el.scrollLeft=t*pxPerSec-offset; zoomAnchor.current=null; return}
      zoomAnchor.current={t,offset}
      useEditor.setState({pxPerSec})
    }
    const onFit = () => setRange(el.clientWidth*.95 / Math.max(1,projectEnd()),0,0)
    const onZoomSelection=(ev:Event)=>{
      const detail=(ev as CustomEvent).detail
      if(detail?.factor){setRange(get().pxPerSec*detail.factor,detail.t,detail.offset);return}
      const {timeSel,doc,selectedIds}=get()
      const ids=new Set(selectedIds)
      const clips=doc.events.filter(e=>ids.has(e.id))
      const range=detail ?? timeSel ?? (clips.length?{start:Math.min(...clips.map(e=>e.start)),end:Math.max(...clips.map(e=>e.start+e.length))}:null)
      if(!range || !(range.end>range.start))return onFit()
      setRange(el.clientWidth*.92/(range.end-range.start),range.start,el.clientWidth*.04)
    }
    const onCenter = () => {
      el.scrollLeft = get().cursor * get().pxPerSec - el.clientWidth / 2
    }
    window.addEventListener('jc:zoom-fit', onFit)
    window.addEventListener('jc:zoom-selection',onZoomSelection)
    window.addEventListener('jc:center', onCenter)
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('scroll', syncHeaders)
      el.removeEventListener('wheel', onWheel)
      window.removeEventListener('jc:zoom-fit', onFit)
      window.removeEventListener('jc:zoom-selection',onZoomSelection)
      cancelAnimationFrame(raf)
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
      const at = Math.max(0, timeAt(x))
      const ti = trackAt(y)
      const trackId = ti >= 0 ? get().doc.tracks[ti].id : newTrackZone(y)
      void placeWhenReady(ids,at,trackId)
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
    const fades = effectiveFades(e0, byTrack.get(e0.trackId) ?? [], s.autoCrossfade)
    const tracks = startDoc.tracks
    const ti0 = tracks.findIndex((t) => t.id === e0.trackId)
    const frame = 1 / s.project.fps
    let ids: Set<string>
    if (mode === 'move') ids = new Set(expandGroups(s.selectedIds.includes(e0.id) ? s.selectedIds : [e0.id]))
    else if (mode === 'slip' || mode === 'slide') ids = new Set(expandGroups([e0.id]))
    else if (mode === 'stretch') {
      const group = new Set(expandGroups([e0.id]))
      ids = new Set(startDoc.events.filter(x => group.has(x.id) && Math.abs(x.start - e0.start) < 1e-6 && Math.abs(x.length - e0.length) < 1e-6).map(x => x.id))
    }
    else {
      // обрезка затрагивает и события группы с тем же краем
      const edge = (x: TLEvent) => (mode === 'trim-start' ? x.start : x.start + x.length)
      ids = new Set(
        expandGroups([e0.id]).filter((id) => {
          const x = startDoc.events.find((y) => y.id === id)!
          return mode.startsWith('fade') || mode === 'level' ? id === e0.id : Math.abs(edge(x) - edge(e0)) < 1e-6
        }),
      )
    }
    // roll: пара клипов, между которыми двигается стык
    const rollPair = mode === 'roll' ? rollRef.current : null
    const edges = rollPair ? cutEdges(startDoc.events, rollPair.left, rollPair.right, expandGroups)
      : mode === 'slide' ? slideEdges(startDoc.events,ids,expandGroups) : null
    const pts = snapPoints(edges ? new Set([...edges.left, ...edges.right, ...edges.moving]) : ids)
    const apply = (events:TLEvent[]) => liveUpdate(() => events === startDoc.events ? startDoc : { ...startDoc, events })
    let moved = false
    let newTrack: NewTrackWhere | null = null
    const labels: Record<DragMode, string> = {
      move: 'Перемещение', slip:'Смещение исходника', slide:'Сдвиг с соседями',
      stretch:'Растяжение', roll:'Сдвиг стыка',
      'trim-start':'Обрезка начала', 'trim-end':'Обрезка конца',
      'fade-in':'Фейд на входе', 'fade-out':'Фейд на выходе',
      level: e0.kind === 'audio' ? 'Громкость' : 'Непрозрачность',
    }
    const audio = e0.kind === 'audio'
    const trackH = tracks[ti0].height
    const levelHeight = Math.max(12, trackH - HEADER_H(trackH) - 12)
    beginGesture()

    const onMove = (pe: PointerEvent) => {
      if (down.pointerId !== pe.pointerId) return
      if (get().gestureStart !== startDoc) return cancel()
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
        apply(slipEvents(startDoc.events, ids, q(dt), sourceLimit))
      } else if (mode === 'stretch') {
        const end = e0.start + e0.length
        apply(stretchEvents(startDoc.events,ids,q(end + dt) - end,frame))
      } else if (mode === 'roll' || mode === 'slide') {
        const edge = rollPair ? rollPair.left.start + rollPair.left.length : e0.start
        dt = q(edge+dt) - edge
        if (snapOn) {
          const b = snapDelta(rollPair ? [edge+dt] : [edge+dt,edge+dt+e0.length],pts)
          if (b) { dt += b.d; snapAt = b.at }
        }
        apply(moveEdges(startDoc.events,edges!,dt,frame,sourceLimit))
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
        const autoShift = st.autoRipple && mode === 'trim-end'
        // У связанных видео и звука одна граница, даже если длины исходников различаются.
        const left = mode === 'trim-start'
        for (const x of startDoc.events) {
          if (!ids.has(x.id)) continue
          const extra = extension(x, left ? 'start' : 'end', sourceLimit(x))
          const available = Math.max(0, x.length - frame)
          dt = left ? Math.max(-x.start, -extra, Math.min(dt, available)) : Math.min(extra, Math.max(dt, -available))
        }
        const events = startDoc.events.map((x) => {
          if (!ids.has(x.id)) return x
          return sliceEvent(x, x.start + (left ? dt : 0), x.start + x.length + (left ? 0 : dt))
        })
        const tracksHit = new Set(startDoc.events.filter((x) => ids.has(x.id)).map((x) => x.trackId))
        const oldEnd = e0.start + e0.length
        const trimmed = { ...startDoc, events }
        liveUpdate(() => autoShift ? ripple(trimmed, st.rippleScope === 'all' ? 'all' : tracksHit, oldEnd, dt, st.rippleScope !== 'tracks', ids) : trimmed)
      } else {
        const pos = levelPosition(e0.level, audio) + (down.clientY - pe.clientY) / levelHeight * (pe.shiftKey ? .1 : 1)
        const value = mode === 'level' ? levelAt(pos, audio)
          : q(mode === 'fade-in' ? fades.fadeIn + dt : fades.fadeOut - dt)
        const updated = changeControl(e0, mode, value)
        liveUpdate(() => ({ ...startDoc, events:startDoc.events.map(x => x === e0 ? updated : x) }))
      }
      const now = get().doc.events.find(x => x.id === e0.id)
      if (now) {
        const tc = (t:number) => formatTimecode(t, s.project.fps)
        const value = mode === 'level' ? levelText(now.level, audio)
          : mode === 'fade-in' ? tc(now.fadeIn) : mode === 'fade-out' ? tc(now.fadeOut)
          : mode === 'slip' ? tc(now.offset) : mode === 'stretch' ? Math.round(rateOf(now)*100)+'% · '+tc(now.length)
          : mode === 'roll' ? tc(get().doc.events.find(x => x.id === rollPair?.right.id)?.start ?? now.start)
          : mode.startsWith('trim') ? tc(now.length) : tc(now.start)
        setHint({ x:clamp(pe.clientX + 14, 8, window.innerWidth - 270), y:Math.max(4, pe.clientY - 38), label:labels[mode], value })
      }
      setSnapT(snapAt)
    }

    const cleanup = () => {
      pending.current = null
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', cancel)
      setSnapT(null)
      setHint(null)
      setNewTrackHint(null)
    }
    const cancel = () => { cleanup(); cancelGesture(startDoc) }
    const onKey = (k:KeyboardEvent) => {
      if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); cancel() }
    }
    const onUp = (pe:PointerEvent) => {
      if (down.pointerId !== pe.pointerId) return
      cleanup()
      if (get().gestureStart !== startDoc) return
      if (moved && mode === 'move' && newTrack) {
        const where = newTrack
        liveUpdate((d) => {
          const r = insertTrackDoc(d, e0.kind, where)
          return { ...r.doc, events: r.doc.events.map((x) => (ids.has(x.id) && x.kind === e0.kind ? { ...x, trackId: r.id } : x)) }
        })
        useEditor.setState({ selectedTrackId: get().doc.tracks.find((t) => get().doc.events.some((x) => x.id === e0.id && x.trackId === t.id))?.id ?? null })
      }
      // для post-edit ripple (F): запоминаем, насколько сдвинулся конец события
      if (moved && ((mode === 'trim-end' && !get().autoRipple) || mode === 'stretch')) {
        const now = get().doc.events.find((x) => x.id === e0.id)
        const tracks = new Set(startDoc.events.filter((x) => ids.has(x.id)).map((x) => x.trackId))
        if (now) recordEdit([...tracks], e0.start + e0.length, now.start + now.length - (e0.start + e0.length))
      }
      endGesture(labels[mode])
      if (!moved && mode === 'move') setCursor(t0)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', cancel)
    pending.current = cancel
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
      pending.current=null
      if (!moved) {
        if (extend) setTimeSel(anchor, Math.max(0, timeAt(pe.clientX)))
        else setTimeSel(null)
        setCursor(Math.max(0, timeAt(pe.clientX)), { keepSel: extend })
      } else {
        const sel = get().timeSel
        if (sel) setCursor(sel.start, { keepSel: true })
      }
    }
    const {cursor,timeSel,sessionId,playOrigin} = get()
    pending.current = watchPointer(down,{
      move: pe => { if(get().sessionId===sessionId) onMove(pe) },
      end: pe => { pending.current=null; if(get().sessionId===sessionId) onUp(pe) },
      cancel: () => { pending.current=null; if(get().sessionId===sessionId) useEditor.setState({ cursor,timeSel,playOrigin }) },
    })
  }

  // ------------------------------------------------------------ обработчики

  const onLanesDown = (ev: React.PointerEvent) => {
    if ((ev.button !== 0 && ev.button !== 1) || (isMac && ev.ctrlKey && ev.button===0)) return
    const s = get()
    useEditor.setState({ focusedArea: 'timeline' })
    const t = Math.max(0, timeAt(ev.clientX))
    const ti = trackAt(ev.clientY)
    const target = (ev.target as HTMLElement).closest<HTMLElement>('[data-event-id]')

    if (runTool(ev,scroller.current!,ti,target?.dataset.eventId,pending,setBox)) return
    if (!target || tool==='time') {
      if (ti >= 0) useEditor.setState({ selectedTrackId: s.doc.tracks[ti].id })
      if (!isMod(ev) && !ev.shiftKey) selectEvents([])
      const anchor = ev.shiftKey ? (s.timeSel ? s.timeSel.start : s.cursor) : t
      startTimeSel(ev, anchor, ev.shiftKey)
      return
    }

    const id = target.dataset.eventId!
    const e = s.doc.events.find((x) => x.id === id)!
    if (!e || pending.current || s.gestureStart) return
    let mode = pointerMode(ev, target)
    if (mode === 'level' || mode.startsWith('fade')) ev.preventDefault()
    // модификаторы как в событийном монтаже: ⌥ — slip, ⌘⌥ — slide, ⌘ + конец события — растяжение
    if (mode === 'move' && ev.altKey) mode = isMod(ev) ? 'slide' : 'slip'
    else if (mode === 'trim-end' && isMod(ev) && !ev.altKey) mode = 'stretch'
    // ⌥ на краю, к которому вплотную примыкает соседний клип, — roll: стык двигается, общая длина та же
    else if ((mode === 'trim-start' || mode === 'trim-end') && ev.altKey && (rollRef.current = rollNeighbor(e, mode))) mode = 'roll'
    if(tool==='slip'||tool==='slide'||tool==='stretch') mode=tool
    if(tool==='roll'){
      const side = t<e.start+e.length/2?'trim-start':'trim-end'
      const pair = rollNeighbor(e,side)
      if(!pair){toast.info('Для сдвига стыка нужен соседний клип без зазора');return}
      rollRef.current=pair
      mode='roll'
    }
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
    if (tool !== 'normal') {
      el.style.cursor = tool==='pan'||tool==='shuffle'?'grab':tool==='zoom'?ev.altKey?'zoom-out':'zoom-in'
        :tool==='time'?'text':['slip','slide','roll','stretch'].includes(tool)?'ew-resize':'crosshair'
      return
    }
    if (!target) {
      el.style.cursor = 'default'
      return
    }
    const mode = pointerMode(ev, target)
    el.style.cursor = mode === 'level' ? 'ns-resize' : mode === 'move' ? (ev.altKey ? 'grab' : 'default') : 'ew-resize'
  }

  const onRulerDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0) return
    const {cursor,playOrigin,sessionId}=get()
    if (pending.current) return
    if (ev.shiftKey) return startTimeSel(ev,get().timeSel?.start ?? cursor,true)
    setCursor(Math.max(0, timeAt(ev.clientX)))
    pending.current = watchPointer(ev,{
      move: pe=>{ if(sessionId===get().sessionId) setCursor(Math.max(0,timeAt(pe.clientX))) },
      end: ()=>{ pending.current=null },
      cancel: ()=>{ pending.current=null; if(sessionId===get().sessionId) useEditor.setState({cursor,playOrigin}) },
    })
  }

  const onMarkerBarDown = (ev: React.PointerEvent) => {
    if (ev.button !== 0) return
    startTimeSel(ev, Math.max(0, timeAt(ev.clientX)), false)
  }

  // ------------------------------------------------------------ drag & drop

  const accepts = (dt: DataTransfer) => [...Object.values(DND), 'Files', 'text/plain'].some((t) => dt.types.includes(t))

  const onDrop = async (ev: React.DragEvent) => {
    ev.preventDefault()
    const dt = ev.dataTransfer
    const t = Math.max(0, timeAt(ev.clientX))
    const ti = trackAt(ev.clientY)
    const trackId = ti >= 0 ? get().doc.tracks[ti].id : newTrackZone(ev.clientY)
    setNewTrackHint(null)
    const evEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-event-id]')
    const target = evEl ? get().doc.events.find((x) => x.id === evEl.dataset.eventId) : undefined

    const mediaId = draggedMedia(dt)
    log('drop', { types: [...dt.types], files: dt.files.length, mediaId, t: +t.toFixed(2), trackId, onEvent: !!target })

    if (mediaId.length) await placeWhenReady(mediaId, t, trackId)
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
      await placeWhenReady(ids,t,trackId)
    }
  }

  // ------------------------------------------------------------ контекстное меню

  const ctx = ctxEvent ? doc.events.find((e) => e.id === ctxEvent) : undefined
  const onContextMenu = (ev: React.MouseEvent) => {
    const el = (ev.target as HTMLElement).closest<HTMLElement>('[data-event-id]')
    const id = el?.dataset.eventId ?? null
    const mode=(ev.target as HTMLElement).closest<HTMLElement>('[data-edit-mode]')?.dataset.editMode
    setCtxFade(mode==='fade-in'||mode==='fade-out'?mode:null)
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
          <LaneGrid pps={pps} viewLeft={view.left} viewRight={view.left + laneW}/>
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
      {hint && <div className="jc-drag-info" style={{ left:hint.x, top:hint.y }}>{hint.label}<b className="font-tc">{hint.value}</b></div>}
      <NestBar />
      <div className="flex min-h-0 flex-1">
      {/* колонка заголовков: своя вертикальная прокрутка синхронизирована с дорожками, по горизонтали не двигается */}
      <div className="flex shrink-0 flex-col border-r border-black/50" style={{ width: HEADER_W }}>
        <div className="border-b border-black/50">
          <CornerTime height={rulerH} />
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

              <div className="jc-lanes" data-tool={tool} onPointerDown={onLanesDown} onPointerMove={onLanesMove}>
                {box && <div className="pointer-events-none absolute z-10 border border-sky-300 bg-sky-400/20" style={{...box,top:box.top+rulerH}}/>}
                {rows}
                {/* пустая область под дорожками */}
                <div style={{ minHeight: 120, width: contentW }} />
              </div>

              {/* оверлеи поверх дорожек */}
              <div
                className="pointer-events-none absolute z-[15]"
                style={{ left: 0, width: contentW, top: rulerH, height: Math.max(tracksH, 0) }}
              >
                <TimeSelOverlay pps={pps} />
                <MarkerLines pps={pps} />
                {snapT !== null && <div className="absolute inset-y-0 w-px bg-sky-300" style={{ left: snapT * pps }} />}
              </div>
              {newTrackHint && (
                <div
                  className="pointer-events-none absolute right-0 z-[22] flex items-center"
                  style={{ left: 0, top: newTrackHint === 'new:top' ? rulerH : rulerH + tracksH, transform: 'translateY(-50%)' }}
                >
                  <div className="h-0.5 flex-1 bg-primary shadow-[0_0_8px_var(--color-primary)]" />
                  <span className="sticky right-2 ml-2 rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground">
                    Новая дорожка
                  </span>
                </div>
              )}
              <CursorLine pps={pps} top={rulerH} viewLeft={view.left} />
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-64">
          {ctx && ctxFade ? <FadeMenu clip={ctx} mode={ctxFade} row={byTrack.get(ctx.trackId)??[]} auto={autoXf}/> : ctx ? (
            <>
              <CtxItem cmd="edit.cut" />
              <CtxItem cmd="edit.copy" />
              <CtxItem cmd="edit.attributes"/>
              <CtxItem cmd="edit.delete" />
              <ContextMenuSeparator />
              <CtxItem cmd="ev.props" />
              <CtxItem cmd="ev.split" />
              <CtxItem cmd="ev.closeFade"/>
              {ctx.kind==='video' && ctx.mediaId && <ContextMenuSub>
                <ContextMenuSubTrigger>Поиск смены сцен</ContextMenuSubTrigger>
                <ContextMenuSubContent>
                  <CtxItem cmd="ev.sceneCuts"/><CtxItem cmd="ev.sceneMarks"/>
                </ContextMenuSubContent>
              </ContextMenuSub>}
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
              {ctx.kind === 'audio' && <><CtxItem cmd="audio.normalize" />
              <ContextMenuSub>
                <ContextMenuSubTrigger>Высота звука</ContextMenuSubTrigger>
                <ContextMenuSubContent>
                  <CtxItem cmd="audio.pitchUp"/><CtxItem cmd="audio.pitchDown"/><CtxItem cmd="audio.pitchReset"/>
                </ContextMenuSubContent>
              </ContextMenuSub></>}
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
                        <FadeShape shape={c.id} out={edge==='out'} audio={ctx.kind==='audio'}/>{c.label}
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
                onSelect={() => updateEvents([ctx.id], (e) => changeControl(changeControl(e,'fade-in',0,true),'fade-out',0,true), 'Сброс ручных фейдов')}
              >
                Сбросить ручные фейды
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

function FadeShape({shape,out,audio}:{shape:NonNullable<TLEvent['fadeInCurve']>;out:boolean;audio:boolean}) {
  const d=fadePath(shape,audio,out,1,29,16)
  return <svg aria-hidden="true" viewBox="0 0 31 16" className="!w-8 !h-4 shrink-0 text-sky-300">
    <path d={d+' L30,16 L1,16 Z'} fill="currentColor" opacity=".14"/>
    <path d={d} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none"/>
  </svg>
}

function FadeMenu({clip,mode,row,auto}:{clip:TLEvent;mode:'fade-in'|'fade-out';row:TLEvent[];auto:boolean}) {
  const fps=useEditor(s=>s.project.fps)
  const out=mode==='fade-out', audio=clip.kind==='audio'
  const f=effectiveFades(clip,row,auto)
  const duration=out?f.fadeOut:f.fadeIn
  const side=out?'На выходе':'На входе'
  const update=(label:string,fn:(x:TLEvent)=>TLEvent)=>updateEvents([clip.id],fn,label)
  return <>
    <ContextMenuLabel className="flex items-center justify-between">{side}<span className="font-tc text-[11px] text-sky-200">{formatTimecode(duration,fps)}</span></ContextMenuLabel>
    <ContextMenuSeparator/>
    {FADE_CURVES.map(c=><ContextMenuCheckboxItem key={c.id} checked={(out?f.outCurve:f.inCurve)===c.id}
      onCheckedChange={()=>update('Кривая фейда',e=>out?{...e,fadeOutCurve:c.id}:{...e,fadeInCurve:c.id})}>
      <FadeShape shape={c.id} out={out} audio={audio}/>{c.label}
    </ContextMenuCheckboxItem>)}
    <ContextMenuSeparator/>
    <ContextMenuSub>
      <ContextMenuSubTrigger>Длительность</ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {[1,3,5,10,15,30,60].filter(n=>n/fps<=clip.length+1e-8).map(n=><ContextMenuItem key={n}
          onSelect={()=>update('Длительность фейда',e=>changeControl(e,mode,n/fps))}>
          {n} кадр{n===1?'':n<5?'а':'ов'}<ContextMenuShortcut>{formatTimecode(n/fps,fps)}</ContextMenuShortcut>
        </ContextMenuItem>)}
        <ContextMenuSeparator/>
        <ContextMenuItem onSelect={()=>useEditor.setState({eventPropsId:clip.id})}>Задать точно…</ContextMenuItem>
      </ContextMenuSubContent>
    </ContextMenuSub>
    <ContextMenuItem disabled={!duration} onSelect={()=>update('Удаление фейда',e=>changeControl(e,mode,0))}>Убрать фейд</ContextMenuItem>
    <ContextMenuItem onSelect={()=>update('Сброс фейда',e=>changeControl(e,mode,0,true))}>Вернуть автоматический</ContextMenuItem>
  </>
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

function CornerTime({height}:{height:number}) {
  const cursor = useEditor(s => s.cursor)
  const fps = useEditor(s => s.project.fps)
  const sel = useEditor(s => s.timeSel)
  return <button type="button" className="jc-time-box" style={{width:HEADER_W-1,height}}
    title={'Перейти к таймкоду · '+shortcutOf('cur.goto')}
    onClick={()=>useEditor.setState({gotoOpen:true})}>
    <span className="font-tc">{formatTimecode(cursor,fps)}</span>
    <small>{sel ? 'Выделение  '+formatTimecode(sel.end-sel.start,fps) : fps.toLocaleString('ru-RU')+' кадр/с'}</small>
  </button>
}

function CursorLine({ pps, top, viewLeft }: { pps:number; top:number; viewLeft:number }) {
  const cursor = useEditor(s => s.cursor)
  if (cursor * pps < viewLeft-1) return null
  return <div className="jc-cursor" style={{left:Math.round(cursor*pps),top}}/>
}

function TimeSelOverlay({ pps }: { pps: number }) {
  const sel = useEditor((s) => s.timeSel)
  if (!sel) return null
  return (
    <div
      className="absolute inset-y-0 border-x border-sky-300/60 bg-sky-200/10"
      style={{ left: sel.start * pps, width: (sel.end - sel.start) * pps }}
    />
  )
}

function MarkerLines({ pps }: { pps: number }) {
  const markers = useEditor((s) => s.doc.markers)
  return (
    <>
      {markers.map((m) => (
        <div key={m.id} className="absolute inset-y-0 border-l border-dashed opacity-50" style={{ left: Math.round(m.time * pps), borderColor:m.color ?? '#ffb165' }} />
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
