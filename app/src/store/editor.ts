import { create } from 'zustand'
import { quantize } from '@/lib/time'
import type { UpdateInfo } from "@/lib/updates"
import type {
  Doc,
  DockTab,
  EnvPoint,
  Keyframe,
  Motion,
  Fx,
  FxType,
  Generator,
  MediaItem,
  PreviewQuality,
  PreviewSize,
  ProjectSettings,
  TLEvent,
  Track,
  TrackKind,
  TransitionType,
} from './types'

/** Скорость события (по умолчанию 1). Время исходника = offset + (t − start) × rate. */
export const rateOf = (e: { rate?: number }) => e.rate ?? 1

export const uid = () => Math.random().toString(36).slice(2, 10)

const TRACK_COLORS = ['#7c6cf2', '#3fa7d6', '#59c27a', '#e0a43a', '#e2655b', '#c46ad8', '#4fc1b6', '#d6cf4a']

export function makeTrack(kind: TrackKind, index: number, name?: string): Track {
  return {
    id: uid(),
    kind,
    name: name ?? '',
    mute: false,
    solo: false,
    level: kind === 'audio' ? 1 : 1,
    pan: 0,
    color: TRACK_COLORS[index % TRACK_COLORS.length],
    height: kind === 'video' ? 76 : 64,
  }
}

export function makeEvent(p: Partial<TLEvent> & Pick<TLEvent, 'trackId' | 'kind' | 'start' | 'length'>): TLEvent {
  return {
    id: uid(),
    mediaId: null,
    gen: null,
    name: '',
    offset: 0,
    fadeIn: 0,
    fadeOut: 0,
    fadeInType: 'fade',
    fadeOutType: 'fade',
    level: 1,
    fx: [],
    groupId: null,
    mute: false,
    ...p,
  }
}

const emptyDoc = (): Doc => ({ tracks: [], events: [], markers: [], regions: [] })

interface HistoryEntry {
  doc: Doc
  label: string
}

export interface EditorState {
  project: ProjectSettings
  media: MediaItem[]
  doc: Doc
  past: HistoryEntry[]
  future: HistoryEntry[]
  gestureStart: Doc | null
  lastAction: string

  cursor: number
  timeSel: { start: number; end: number } | null
  loop: boolean
  playing: boolean
  playRate: number
  playOrigin: number

  selectedIds: string[]
  selectedTrackId: string | null
  focusedArea: 'timeline' | 'tracklist' | 'media'
  clipboard: { events: TLEvent[]; base: number } | null

  pxPerSec: number
  snap: boolean
  autoRipple: boolean
  ignoreGrouping: boolean
  autoCrossfade: boolean
  quantizeFrames: boolean
  wheelZoom: boolean

  masterLevel: number
  masterMute: boolean
  previewQuality: PreviewQuality
  previewSize: PreviewSize
  overlays: boolean
  dockTab: DockTab
  notes: string

  shortcutsOpen: boolean
  propsOpen: boolean
  gotoOpen: boolean
  aboutOpen: boolean
  updateOpen: boolean
  startOpen: boolean
  dirty: boolean
  /** последняя правка для post-edit ripple (F): дорожки, место и величина сдвига */
  lastEdit: { trackIds: string[]; at: number; delta: number } | null
  savePrompt: { action: string; resolve: (a: 'save' | 'discard' | 'cancel') => void } | null
  startCancelable: boolean
  projectPath: string | null
  projectCreated: string | null
  missingMedia: string[]
  updateFound: UpdateInfo | null
  showEnvelopes: boolean
  renderOpen: boolean
  eventPropsId: string | null
  trimmer: { mediaId: string; in: number; out: number } | null
  motionTarget: { kind: 'event' | 'track'; id: string } | null
  fxTarget: string | null // событие, для которого открыто окно «Эффекты события»
}

export const useEditor = create<EditorState>(() => ({
  project: { name: 'Без названия', width: 1920, height: 1080, fps: 29.97, sampleRate: 48000 },
  media: [],
  doc: emptyDoc(),
  past: [],
  future: [],
  gestureStart: null,
  lastAction: '',

  cursor: 0,
  timeSel: null,
  loop: false,
  playing: false,
  playRate: 1,
  playOrigin: 0,

  selectedIds: [],
  selectedTrackId: null,
  focusedArea: 'timeline',
  clipboard: null,

  pxPerSec: 60,
  snap: true,
  autoRipple: false,
  ignoreGrouping: false,
  autoCrossfade: true,
  quantizeFrames: true,
  wheelZoom: true,

  masterLevel: 1,
  masterMute: false,
  previewQuality: 'preview',
  previewSize: 'auto',
  overlays: false,
  dockTab: 'media',
  notes: '',

  shortcutsOpen: false,
  propsOpen: false,
  gotoOpen: false,
  aboutOpen: false,
  updateOpen: false,
  startOpen: true,
  dirty: false,
  lastEdit: null,
  savePrompt: null,
  startCancelable: false,
  projectPath: null,
  projectCreated: null,
  missingMedia: [],
  updateFound: null,
  showEnvelopes: true,
  renderOpen: false,
  eventPropsId: null,
  trimmer: null,
  motionTarget: null,
  fxTarget: null,
}))

const get = useEditor.getState
const set = useEditor.setState

// ---------------------------------------------------------------- история

const HISTORY_LIMIT = 1000

/** Атомарная правка документа с записью в историю. */
export function commit(label: string, recipe: (d: Doc) => Doc) {
  const s = get()
  const next = recipe(s.doc)
  if (next === s.doc) return
  set({
    doc: next,
    past: [...s.past, { doc: s.doc, label }].slice(-HISTORY_LIMIT),
    future: [],
    lastAction: label,
  })
}

/** Начало жеста (перетаскивание): изменения идут «вживую», в историю — один шаг. */
export function beginGesture() {
  set({ gestureStart: get().doc })
}
export function liveUpdate(recipe: (d: Doc) => Doc) {
  set({ doc: recipe(get().doc) })
}
export function endGesture(label: string) {
  const s = get()
  if (!s.gestureStart) return
  if (s.gestureStart !== s.doc) {
    set({
      past: [...s.past, { doc: s.gestureStart, label }].slice(-HISTORY_LIMIT),
      future: [],
      lastAction: label,
    })
  }
  set({ gestureStart: null })
}

export function undo() {
  const s = get()
  const prev = s.past[s.past.length - 1]
  if (!prev) return
  set({
    doc: prev.doc,
    past: s.past.slice(0, -1),
    future: [{ doc: s.doc, label: prev.label }, ...s.future],
    lastAction: `Отменено: ${prev.label}`,
  })
}

export function redo() {
  const s = get()
  const next = s.future[0]
  if (!next) return
  set({
    doc: next.doc,
    past: [...s.past, { doc: s.doc, label: next.label }],
    future: s.future.slice(1),
    lastAction: `Повторено: ${next.label}`,
  })
}

// ---------------------------------------------------------------- вспомогательное

export const fps = () => get().project.fps
export const q = (t: number) => (get().quantizeFrames ? quantize(t, fps()) : t)
export const frame = () => 1 / fps()

export function projectEnd(doc: Doc = get().doc) {
  return doc.events.reduce((m, e) => Math.max(m, e.start + e.length), 0)
}

export function mediaById(id: string | null) {
  return id ? get().media.find((m) => m.id === id) : undefined
}

/** Максимальная длина исходника для события (Infinity — для картинок и генераторов). */
export function sourceLimit(e: TLEvent) {
  const m = mediaById(e.mediaId)
  if (!m || m.kind === 'image') return Infinity
  return m.duration
}

/** id выбранных событий + их групп (если группировка не игнорируется). */
export function expandGroups(ids: string[], doc: Doc = get().doc) {
  if (get().ignoreGrouping) return ids
  const groups = new Set(doc.events.filter((e) => ids.includes(e.id) && e.groupId).map((e) => e.groupId))
  const out = new Set(ids)
  for (const e of doc.events) if (e.groupId && groups.has(e.groupId)) out.add(e.id)
  return [...out]
}

// ---------------------------------------------------------------- курсор и выделение

export function setCursor(t: number, opts: { keepSel?: boolean } = {}) {
  const c = Math.max(0, q(t))
  set({ cursor: c })
  if (!opts.keepSel && !get().playing) set({ playOrigin: c })
}

export function setTimeSel(a: number | null, b?: number) {
  if (a === null || b === undefined) return set({ timeSel: null })
  const start = Math.max(0, q(Math.min(a, b)))
  const end = Math.max(0, q(Math.max(a, b)))
  set({ timeSel: end - start > 1e-6 ? { start, end } : null })
}

export function selectEvents(ids: string[], mode: 'replace' | 'toggle' | 'add' = 'replace') {
  const s = get()
  let next: string[]
  if (mode === 'replace') next = ids
  else if (mode === 'add') next = [...new Set([...s.selectedIds, ...ids])]
  else {
    const cur = new Set(s.selectedIds)
    for (const id of ids) {
      if (cur.has(id)) cur.delete(id)
      else cur.add(id)
    }
    next = [...cur]
  }
  set({ selectedIds: next })
}

export function selectAll() {
  set({ selectedIds: get().doc.events.map((e) => e.id) })
}

export function deselectAll() {
  set({ selectedIds: [], timeSel: null })
}

// ---------------------------------------------------------------- дорожки

export function insertTrack(kind: TrackKind) {
  const s = get()
  const tracks = s.doc.tracks
  const t = makeTrack(kind, tracks.length)
  // видео — над текущей выбранной видеодорожкой (или сверху), аудио — в конец
  let idx = tracks.length
  const selIdx = tracks.findIndex((x) => x.id === s.selectedTrackId)
  if (kind === 'video') {
    if (selIdx >= 0 && tracks[selIdx].kind === 'video') idx = selIdx
    else idx = 0
  } else if (selIdx >= 0 && tracks[selIdx].kind === 'audio') idx = selIdx + 1
  commit(kind === 'video' ? 'Вставка видеодорожки' : 'Вставка аудиодорожки', (d) => ({
    ...d,
    tracks: [...d.tracks.slice(0, idx), t, ...d.tracks.slice(idx)],
  }))
  set({ selectedTrackId: t.id })
  return t
}

export function deleteTrack(id: string) {
  commit('Удаление дорожки', (d) => ({
    ...d,
    tracks: d.tracks.filter((t) => t.id !== id),
    events: d.events.filter((e) => e.trackId !== id),
  }))
}

export function updateTrack(id: string, patch: Partial<Track>, label?: string) {
  const recipe = (d: Doc) => ({ ...d, tracks: d.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) })
  if (label) commit(label, recipe)
  else liveUpdate(recipe)
}

export function toggleTrackFlag(flag: 'mute' | 'solo', exclusive = false) {
  const s = get()
  const id = s.selectedTrackId
  if (!id) return
  commit(flag === 'mute' ? 'Заглушить дорожку' : 'Соло дорожки', (d) => ({
    ...d,
    tracks: d.tracks.map((t) =>
      t.id === id ? { ...t, [flag]: !t[flag] } : exclusive ? { ...t, [flag]: false } : t,
    ),
  }))
}

export function setAllTrackHeights(delta: number | 'reset') {
  commit('Высота дорожек', (d) => ({
    ...d,
    tracks: d.tracks.map((t) => ({
      ...t,
      height:
        delta === 'reset'
          ? t.kind === 'video'
            ? 76
            : 64
          : Math.min(220, Math.max(36, t.height + delta)),
    })),
  }))
}

/** Куда вставлять новую дорожку при перетаскивании выше/ниже существующих. */
export type NewTrackWhere = 'new:top' | 'new:bottom'

/**
 * Вставить новую дорожку рядом с дорожками того же типа:
 * видео сверху — в самый верх, видео снизу — после последней видеодорожки,
 * аудио сверху — перед первой аудиодорожкой, аудио снизу — в самый низ.
 */
export function insertTrackDoc(d: Doc, kind: TrackKind, where: NewTrackWhere): { doc: Doc; id: string } {
  const t = makeTrack(kind, d.tracks.length)
  const idxs = d.tracks.map((x, i) => (x.kind === kind ? i : -1)).filter((i) => i >= 0)
  let at: number
  if (where === 'new:top') at = kind === 'video' ? 0 : (idxs[0] ?? d.tracks.length)
  else at = kind === 'video' ? (idxs.length ? idxs[idxs.length - 1] + 1 : 0) : d.tracks.length
  return { doc: { ...d, tracks: [...d.tracks.slice(0, at), t, ...d.tracks.slice(at)] }, id: t.id }
}

/** Найти дорожку нужного типа или создать её (preferId = 'new:top' / 'new:bottom' — всегда новая). */
function ensureTrack(d: Doc, kind: TrackKind, preferId?: string | null): { doc: Doc; id: string } {
  if (preferId === 'new:top' || preferId === 'new:bottom') return insertTrackDoc(d, kind, preferId)
  const pref = d.tracks.find((t) => t.id === preferId && t.kind === kind)
  if (pref) return { doc: d, id: pref.id }
  const any = d.tracks.find((t) => t.kind === kind)
  if (any) return { doc: d, id: any.id }
  const t = makeTrack(kind, d.tracks.length)
  const tracks = kind === 'video' ? [t, ...d.tracks] : [...d.tracks, t]
  return { doc: { ...d, tracks }, id: t.id }
}

// ---------------------------------------------------------------- события

/** Поместить медиа на таймлайн: видео+аудио создаются сгруппированными. */
export function placeMedia(mediaId: string, at: number, trackId?: string | null, range?: { in: number; out: number }) {
  const m = mediaById(mediaId)
  if (!m) return
  const offset = range && m.kind !== "image" ? range.in : 0
  const len = range ? range.out - range.in : m.kind === "image" ? 5 : m.duration
  const start = q(Math.max(0, at))
  const groupId = m.hasVideo && m.hasAudio ? uid() : null
  const created: string[] = []
  commit(`Добавление «${m.name}»`, (d0) => {
    let d = d0
    const target = d.tracks.find((t) => t.id === trackId)
    if (m.hasVideo || m.kind === 'image') {
      const r = ensureTrack(d, 'video', trackId?.startsWith('new:') ? trackId : target?.kind === 'video' ? target.id : null)
      d = r.doc
      const e = makeEvent({ trackId: r.id, kind: 'video', mediaId, name: m.name, start, length: len, groupId, offset })
      created.push(e.id)
      d = { ...d, events: [...d.events, e] }
    }
    if (m.hasAudio) {
      const r = ensureTrack(d, 'audio', trackId?.startsWith('new:') ? trackId : target?.kind === 'audio' ? target.id : null)
      d = r.doc
      const e = makeEvent({ trackId: r.id, kind: 'audio', mediaId, name: m.name, start, length: len, groupId, offset })
      created.push(e.id)
      d = { ...d, events: [...d.events, e] }
    }
    return d
  })
  set({ selectedIds: created })
}

export function placeGenerator(gen: Generator, name: string, at: number, trackId?: string | null) {
  let id = ''
  commit(`Генератор «${name}»`, (d0) => {
    const r = ensureTrack(d0, 'video', trackId)
    const e = makeEvent({ trackId: r.id, kind: 'video', gen, name, start: q(at), length: 5 })
    id = e.id
    return { ...r.doc, events: [...r.doc.events, e] }
  })
  set({ selectedIds: [id] })
}

export function updateEvents(ids: string[], fn: (e: TLEvent) => TLEvent, label?: string) {
  const set_ = new Set(ids)
  const recipe = (d: Doc) => ({ ...d, events: d.events.map((e) => (set_.has(e.id) ? fn(e) : e)) })
  if (label) commit(label, recipe)
  else liveUpdate(recipe)
}

/** Сдвиг событий, стоящих после `from` на указанных дорожках (риппл). */
/** Запомнить правку, после которой можно сделать post-edit ripple. */
export function recordEdit(trackIds: string[], at: number, delta: number) {
  if (Math.abs(delta) > 1e-6) set({ lastEdit: { trackIds, at, delta } })
}

/**
 * Post-edit ripple: сдвинуть всё, что стоит после места последней правки, на её величину.
 * 'tracks' — затронутые дорожки (F), 'markers' — плюс маркеры и регионы (⌘F), 'all' — все дорожки (⌘⇧F).
 */
export function postEditRipple(scope: 'tracks' | 'markers' | 'all') {
  const e = get().lastEdit
  if (!e) return
  const ids = new Set(e.trackIds)
  commit(scope === 'all' ? 'Риппл всех дорожек' : 'Риппл после правки', (d) => {
    const moved = ripple(d, scope === 'all' ? 'all' : ids, e.at, e.delta)
    if (scope !== 'markers') return moved
    return {
      ...moved,
      markers: d.markers.map((m) => (m.time >= e.at - 1e-6 ? { ...m, time: Math.max(0, m.time + e.delta) } : m)),
      regions: d.regions.map((r) => (r.start >= e.at - 1e-6 ? { ...r, start: Math.max(0, r.start + e.delta), end: Math.max(0, r.end + e.delta) } : r)),
    }
  })
  set({ lastEdit: null })
}

function ripple(d: Doc, trackIds: Set<string> | 'all', from: number, delta: number): Doc {
  return {
    ...d,
    events: d.events.map((e) =>
      (trackIds === 'all' || trackIds.has(e.trackId)) && e.start >= from - 1e-6
        ? { ...e, start: Math.max(0, e.start + delta) }
        : e,
    ),
    markers: trackIds === 'all' ? d.markers.map((m) => (m.time >= from ? { ...m, time: m.time + delta } : m)) : d.markers,
    // точки огибающих сдвигаются вместе с событиями
    tracks: d.tracks.map((t) => {
      if (trackIds !== "all" && !trackIds.has(t.id)) return t
      const sh = (env?: EnvPoint[] | null) => env?.map((p) => (p.t >= from - 1e-6 ? { ...p, t: Math.max(0, p.t + delta) } : p))
      return t.levelEnv || t.panEnv ? { ...t, levelEnv: sh(t.levelEnv) ?? t.levelEnv, panEnv: sh(t.panEnv) ?? t.panEnv } : t
    }),
  }
}

export function deleteSelection() {
  const s = get()
  // есть выделение времени и нет выделенных событий — удаляем отрезок времени
  if (s.selectedIds.length === 0 && s.timeSel) return deleteTimeRange(s.timeSel.start, s.timeSel.end)
  const ids = new Set(expandGroups(s.selectedIds))
  if (!ids.size) return
  commit('Удаление', (d) => {
    const removed = d.events.filter((e) => ids.has(e.id))
    let next: Doc = { ...d, events: d.events.filter((e) => !ids.has(e.id)) }
    if (s.autoRipple) {
      // по каждой дорожке сдвигаем хвост на длину удалённого
      for (const e of [...removed].sort((a, b) => b.start - a.start)) {
        next = ripple(next, new Set([e.trackId]), e.start + e.length, -e.length)
      }
    }
    return next
  })
  set({ selectedIds: [] })
  if (!s.autoRipple) {
    const removed = s.doc.events.filter((e) => ids.has(e.id))
    if (removed.length) {
      const at = Math.max(...removed.map((e) => e.start + e.length))
      const len = at - Math.min(...removed.map((e) => e.start))
      recordEdit([...new Set(removed.map((e) => e.trackId))], at, -len)
    }
  }
}

/** Вырезать отрезок времени на всех дорожках (используется Delete при выделении времени). */
export function deleteTimeRange(a: number, b: number) {
  const len = b - a
  commit('Удаление отрезка', (d) => {
    const out: TLEvent[] = []
    for (const e of d.events) {
      const end = e.start + e.length
      if (end <= a || e.start >= b) {
        out.push(e)
        continue
      }
      if (e.start < a) out.push({ ...e, length: a - e.start, fadeOut: Math.min(e.fadeOut, a - e.start) })
      if (end > b)
        out.push({
          ...e,
          id: e.start < a ? uid() : e.id,
          start: b,
          length: end - b,
          offset: e.offset + (b - e.start) * rateOf(e),
          fadeIn: e.start < a ? 0 : e.fadeIn,
        })
    }
    let next: Doc = { ...d, events: out }
    if (get().autoRipple) next = ripple(next, 'all', b, -len)
    return next
  })
  set({ timeSel: null })
}

/** Разрезать события в точке t (S). Если выделение пустое — режутся все события под курсором. */
export function splitAt(t = get().cursor) {
  const s = get()
  const candidates = s.doc.events.filter((e) => e.start < t - 1e-6 && e.start + e.length > t + 1e-6)
  const sel = new Set(expandGroups(s.selectedIds))
  const targets = sel.size ? candidates.filter((e) => sel.has(e.id)) : candidates
  if (!targets.length) return
  const tIds = new Set(targets.map((e) => e.id))
  const newIds: string[] = []
  // правые половины одной группы получают новую общую группу
  const regroup = new Map<string, string>()
  commit('Разрезание', (d) => {
    const out: TLEvent[] = []
    for (const e of d.events) {
      if (!tIds.has(e.id)) {
        out.push(e)
        continue
      }
      const left = t - e.start
      let groupId = e.groupId
      if (groupId) {
        if (!regroup.has(groupId)) regroup.set(groupId, uid())
        groupId = regroup.get(groupId)!
      }
      out.push({ ...e, length: left, fadeOut: 0 })
      const r = { ...e, id: uid(), start: t, length: e.length - left, offset: e.offset + left * rateOf(e), fadeIn: 0, groupId }
      newIds.push(r.id)
      out.push(r)
    }
    return { ...d, events: out }
  })
  if (sel.size) set({ selectedIds: newIds })
}

/** Обрезать начало/конец выделенных событий по курсору (Alt+[ / Alt+]). */
export function trimToCursor(side: 'start' | 'end') {
  const s = get()
  const t = s.cursor
  const ids = expandGroups(s.selectedIds)
  updateEvents(
    ids,
    (e) => {
      const end = e.start + e.length
      if (t <= e.start || t >= end) return e
      if (side === 'start') return { ...e, start: t, length: end - t, offset: e.offset + (t - e.start) * rateOf(e), fadeIn: 0 }
      return { ...e, length: t - e.start, fadeOut: 0 }
    },
    side === 'start' ? 'Обрезка начала' : 'Обрезка конца',
  )
}

/** Обрезать выделенные события по выделению времени (Ctrl+T). */
export function trimToSelection() {
  const s = get()
  if (!s.timeSel) return
  const { start: a, end: b } = s.timeSel
  const ids = new Set(expandGroups(s.selectedIds.length ? s.selectedIds : s.doc.events.map((e) => e.id)))
  commit('Обрезка по выделению', (d) => ({
    ...d,
    events: d.events.flatMap((e) => {
      if (!ids.has(e.id)) return [e]
      const end = e.start + e.length
      const ns = Math.max(a, e.start)
      const ne = Math.min(b, end)
      if (ne <= ns) return []
      return [{ ...e, start: ns, length: ne - ns, offset: e.offset + (ns - e.start) * rateOf(e), fadeIn: Math.min(e.fadeIn, ne - ns), fadeOut: Math.min(e.fadeOut, ne - ns) }]
    }),
  }))
}

export function nudgeSelected(dt: number) {
  const ids = expandGroups(get().selectedIds)
  updateEvents(ids, (e) => ({ ...e, start: Math.max(0, e.start + dt) }), 'Сдвиг событий')
}

export function moveSelectedTrack(dir: -1 | 1) {
  const s = get()
  const ids = new Set(s.selectedIds)
  if (!ids.size) return
  const tracks = s.doc.tracks
  commit('Перенос на дорожку', (d) => ({
    ...d,
    events: d.events.map((e) => {
      if (!ids.has(e.id)) return e
      const i = tracks.findIndex((t) => t.id === e.trackId)
      for (let j = i + dir; j >= 0 && j < tracks.length; j += dir) {
        if (tracks[j].kind === e.kind) return { ...e, trackId: tracks[j].id }
      }
      return e
    }),
  }))
}

export function groupSelected() {
  const ids = get().selectedIds
  if (ids.length < 2) return
  const g = uid()
  updateEvents(ids, (e) => ({ ...e, groupId: g }), 'Группировка')
}

export function ungroupSelected() {
  const ids = get().selectedIds
  updateEvents(ids, (e) => ({ ...e, groupId: null }), 'Разгруппировка')
}

export function selectGroup() {
  set({ selectedIds: expandGroups(get().selectedIds) })
}

export function copySelection(cut = false) {
  const s = get()
  const ids = new Set(expandGroups(s.selectedIds))
  const events = s.doc.events.filter((e) => ids.has(e.id))
  if (!events.length) return
  const base = Math.min(...events.map((e) => e.start))
  set({ clipboard: { events, base } })
  if (cut) deleteSelection()
}

export function paste() {
  const s = get()
  const cb = s.clipboard
  if (!cb) return
  const groupMap = new Map<string, string>()
  const fresh = cb.events.map((e) => {
    let groupId = e.groupId
    if (groupId) {
      if (!groupMap.has(groupId)) groupMap.set(groupId, uid())
      groupId = groupMap.get(groupId)!
    }
    return { ...e, id: uid(), start: s.cursor + (e.start - cb.base), groupId }
  })
  commit('Вставка', (d) => {
    const trackIds = new Set(d.tracks.map((t) => t.id))
    return { ...d, events: [...d.events, ...fresh.filter((e) => trackIds.has(e.trackId))] }
  })
  const end = Math.max(...fresh.map((e) => e.start + e.length))
  set({ selectedIds: fresh.map((e) => e.id), cursor: end })
}

export function addFx(ids: string[], type: FxType) {
  if (!ids.length) return
  updateEvents(
    ids,
    (e) => (e.kind === 'video' ? { ...e, fx: [...e.fx, { id: uid(), type, amount: defaultFxAmount(type) } as Fx] } : e),
    'Добавление эффекта',
  )
}

export function defaultFxAmount(type: FxType) {
  switch (type) {
    case 'brightness':
    case 'contrast':
    case 'saturate':
      return 1.3
    case 'blur':
      return 4
    case 'hue':
      return 90
    default:
      return 1
  }
}

export function setTransition(id: string, edge: 'in' | 'out', type: TransitionType) {
  updateEvents(
    [id],
    (e) =>
      edge === 'in'
        ? { ...e, fadeInType: type, fadeIn: e.fadeIn || Math.min(1, e.length / 2) }
        : { ...e, fadeOutType: type, fadeOut: e.fadeOut || Math.min(1, e.length / 2) },
    'Переход',
  )
}

// ---------------------------------------------------------------- огибающие и движение

export type EnvKind = 'levelEnv' | 'panEnv'

/** V / P: вставить огибающую на выбранную дорожку; remove — удалить (Shift+V / Shift+P). */
export function toggleEnvelope(kind: EnvKind, remove = false) {
  const s = get()
  const tr = s.doc.tracks.find((t) => t.id === s.selectedTrackId)
  if (!tr || (kind === 'panEnv' && tr.kind !== 'audio')) return
  const name = kind === 'levelEnv' ? (tr.kind === 'audio' ? 'громкости' : 'уровня') : 'панорамы'
  if (remove) {
    if (tr[kind]) updateTrack(tr.id, { [kind]: null }, `Удаление огибающей ${name}`)
    return
  }
  if (tr[kind]) {
    set({ showEnvelopes: !s.showEnvelopes })
    return
  }
  const v = kind === 'levelEnv' ? 1 : 0
  updateTrack(tr.id, { [kind]: [{ t: 0, v }] }, `Огибающая ${name}`)
  set({ showEnvelopes: true })
}

export function setEnvelope(trackId: string, kind: EnvKind, pts: EnvPoint[], label?: string) {
  updateTrack(trackId, { [kind]: pts }, label)
}

export function setTrackMotion(trackId: string, m: Motion, label?: string) {
  updateTrack(trackId, { motion: m }, label)
}

export function setPanCrop(eventId: string, kfs: Keyframe[], label?: string) {
  updateEvents([eventId], (e) => ({ ...e, panCrop: kfs }), label)
}

// ---------------------------------------------------------------- маркеры и регионы

export function insertMarker() {
  const t = get().cursor
  commit('Маркер', (d) => ({
    ...d,
    markers: [...d.markers, { id: uid(), time: t, label: '' }].sort((a, b) => a.time - b.time),
  }))
}

export function insertRegion() {
  const s = get()
  if (!s.timeSel) return
  const { start, end } = s.timeSel
  commit('Регион', (d) => ({ ...d, regions: [...d.regions, { id: uid(), start, end, label: '' }] }))
}

export function jumpMarker(dir: -1 | 1) {
  const s = get()
  const pts = [
    0,
    projectEnd(),
    ...s.doc.markers.map((m) => m.time),
    ...s.doc.regions.flatMap((r) => [r.start, r.end]),
  ].sort((a, b) => a - b)
  const c = s.cursor
  const t = dir > 0 ? pts.find((p) => p > c + 1e-6) : [...pts].reverse().find((p) => p < c - 1e-6)
  if (t !== undefined) setCursor(t)
}

export function jumpEditPoint(dir: -1 | 1) {
  const s = get()
  const pts = s.doc.events.flatMap((e) => [e.start, e.start + e.length]).sort((a, b) => a - b)
  const c = s.cursor
  const t = dir > 0 ? pts.find((p) => p > c + 1e-6) : [...pts].reverse().find((p) => p < c - 1e-6)
  if (t !== undefined) setCursor(t)
}

/** Цифры 0–9: перейти к маркеру с этим номером (по порядку). */
export function gotoMarkerIndex(n: number) {
  const m = get().doc.markers[n === 0 ? 9 : n - 1]
  if (m) setCursor(m.time)
}

// ---------------------------------------------------------------- масштаб

export const ZOOM_MIN = 0.5
export const ZOOM_MAX = 2400

export function zoom(factor: number) {
  const s = get()
  set({ pxPerSec: Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, s.pxPerSec * factor)) })
}

// ---------------------------------------------------------------- проект

export function newProject(settings: Partial<ProjectSettings> = {}) {
  set({
    doc: {
      tracks: [makeTrack('video', 0, ''), makeTrack('audio', 1, '')],
      events: [],
      markers: [],
      regions: [],
    },
    past: [],
    future: [],
    cursor: 0,
    timeSel: null,
    selectedIds: [],
    media: [],
    notes: '',
    projectPath: null,
    projectCreated: new Date().toISOString(),
    project: { ...get().project, name: 'Без названия', ...settings },
    lastAction: 'Новый проект',
  })
}

/**
 * Формат файла проекта JurasCodec (.jcproj) — JSON с версией схемы.
 * v1 — ранние сборки (без путей к медиа), v2 — текущий: пути к файлам, даты, версия программы.
 */
export const PROJECT_FORMAT = 'jurascodec-project'
export const PROJECT_VERSION = 2
export const PROJECT_EXT = 'jcproj'

type MediaRecord = Pick<MediaItem, 'id' | 'name' | 'kind' | 'size' | 'mime' | 'duration' | 'width' | 'height' | 'hasVideo' | 'hasAudio'> & {
  path?: string | null
}

export interface ProjectFile {
  format: typeof PROJECT_FORMAT
  version: 1 | 2
  app?: { name: 'JurasCodec'; version: string }
  created?: string
  modified?: string
  project: ProjectSettings
  doc: Doc
  media: MediaRecord[]
  notes: string
}

export function serialize(appVersion = ''): ProjectFile {
  const s = get()
  const now = new Date().toISOString()
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    app: { name: 'JurasCodec', version: appVersion },
    created: s.projectCreated ?? now,
    modified: now,
    project: s.project,
    doc: s.doc,
    media: s.media.map(({ id, name, kind, size, mime, duration, width, height, hasVideo, hasAudio, path }) => ({
      id,
      name,
      kind,
      size,
      mime,
      duration: Number.isFinite(duration) ? duration : -1,
      width,
      height,
      hasVideo,
      hasAudio,
      path: path ?? null,
    })),
    notes: s.notes,
  }
}

/** Загрузить проект. Все медиа сначала офлайн — подключение выполняет reconnectProjectMedia(). */
export function load(file: ProjectFile, projectPath: string | null = null) {
  if (file?.format !== PROJECT_FORMAT) throw new Error('Это не файл проекта JurasCodec')
  if (file.version > PROJECT_VERSION) throw new Error('Проект создан в более новой версии JurasCodec — обновите программу')
  set({
    project: file.project,
    doc: {
      tracks: file.doc.tracks ?? [],
      events: file.doc.events ?? [],
      markers: file.doc.markers ?? [],
      regions: file.doc.regions ?? [],
    },
    notes: file.notes ?? '',
    media: file.media.map((m) => ({
      ...m,
      path: m.path ?? null,
      duration: m.duration == null || m.duration < 0 ? Infinity : m.duration,
      url: null,
      thumbs: [],
      peaks: null,
      peaksRate: 0,
      status: 'offline' as const,
    })),
    projectPath,
    projectCreated: file.created ?? null,
    past: [],
    future: [],
    selectedIds: [],
    cursor: 0,
    timeSel: null,
    lastAction: 'Проект открыт',
  })
}
