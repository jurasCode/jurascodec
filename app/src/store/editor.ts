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
  Marker,
  Region,
  Nest,
  Take,
  Bus,
  ShortClip,
} from './types'
import { mapNested } from '@/lib/flatten'

import { rateOf, sliceEvent, srcTime } from '@/lib/clipTime'
export { rateOf, speedAt, speedIntegral, srcSpan, srcTime } from '@/lib/clipTime'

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
  sessionId: number // отличает открытые проекты, даже если путь и id медиа совпадают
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
  useProxies: boolean // превью по прокси (если созданы)
  previewCache: import('@/lib/previewCache').CacheInfo | null // кэш превью (полоса на линейке)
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
  afxTarget: string | null // аудиодорожка, для которой открыто окно эффектов
  historyOpen: boolean // окно истории действий
  markerEdit: { kind: 'marker' | 'region'; id: string } | null // правка имени и цвета маркера/региона
  speedTarget: string | null // событие, для которого открыт редактор кривой скорости
  multicamMode: boolean // режим мультикамеры: сетка ракурсов в превью, клавиши 1–9 переключают ракурс
  nestStack: NestFrame[] // открытые вложенные таймлайны (правка внутри); пусто — основной проект
}

export const useEditor = create<EditorState>(() => ({
  sessionId: 0,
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
  useProxies: true,
  previewCache: null,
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
  afxTarget: null,
  historyOpen: false,
  markerEdit: null,
  speedTarget: null,
  multicamMode: false,
  nestStack: [],
}))

const get = useEditor.getState
const set = useEditor.setState

// ---------------------------------------------------------------- история

const HISTORY_LIMIT = 500
const HISTORY_MIN = 30
/** Общий бюджет снимков в истории (по числу событий и вложений) — память не растёт бесконечно на больших проектах. */
const HISTORY_WEIGHT_BUDGET = 40_000

function docWeight(d: Doc) {
  let w = 10 + d.events.length + d.tracks.length
  if (d.nests) for (const n of Object.values(d.nests)) w += n.events.length + n.tracks.length
  return w
}

function trimHistory(list: HistoryEntry[]): HistoryEntry[] {
  const capped = list.length > HISTORY_LIMIT ? list.slice(-HISTORY_LIMIT) : list
  let sum = 0
  let cut = 0
  for (let i = capped.length - 1; i >= 0; i--) {
    sum += docWeight(capped[i].doc)
    if (sum > HISTORY_WEIGHT_BUDGET && capped.length - i > HISTORY_MIN) {
      cut = i + 1
      break
    }
  }
  return cut > 0 ? capped.slice(cut) : capped
}

/** Атомарная правка документа с записью в историю. */
export function commit(label: string, recipe: (d: Doc) => Doc) {
  const s = get()
  const next = recipe(s.doc)
  if (next === s.doc) return
  set({
    doc: next,
    past: trimHistory([...s.past, { doc: s.doc, label }]),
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
      past: trimHistory([...s.past, { doc: s.gestureStart, label }]),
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
    selectedIds: s.selectedIds.filter((id) => prev.doc.events.some((e) => e.id === id)),
    lastEdit: null,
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
    selectedIds: s.selectedIds.filter((id) => next.doc.events.some((e) => e.id === id)),
    lastEdit: null,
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
  if (!m || m.status !== 'ready') return
  const offset = range && m.kind !== "image" ? range.in : 0
  const len = range ? range.out - range.in : m.kind === "image" ? 5 : m.duration
  if (!Number.isFinite(len) || len <= 0 || !Number.isFinite(at)) return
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

/** Субтитры: новая верхняя видеодорожка «Субтитры» с текстовыми событиями (внизу кадра, с подложкой). */
export function placeSubtitles(items: { start: number; end: number; text: string }[]) {
  if (!items.length) return
  commit(`Субтитры (${items.length})`, (d0) => {
    const r = insertTrackDoc(d0, 'video', 'new:top')
    const doc = { ...r.doc, tracks: r.doc.tracks.map((t) => (t.id === r.id ? { ...t, name: 'Субтитры' } : t)) }
    const evs = items.map((it) =>
      makeEvent({
        trackId: r.id,
        kind: 'video',
        name: it.text.split('\n')[0].slice(0, 40),
        start: q(it.start),
        length: Math.max(0.1, q(it.end) - q(it.start)),
        gen: { type: 'text', color: '#ffffff', color2: '#000000', text: it.text, size: 0.055, x: 0.5, y: 0.88, align: 'center', box: true, outline: 0.04 },
      }),
    )
    return { ...doc, events: [...doc.events, ...evs] }
  })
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
  if (!(len > 0)) return
  const rightGroups = new Map<string, string>()
  commit('Удаление отрезка', (d) => {
    const out: TLEvent[] = []
    for (const e of d.events) {
      const end = e.start + e.length
      if (end <= a || e.start >= b) {
        out.push(e)
        continue
      }
      if (e.start < a) out.push({ ...sliceEvent(e, e.start, a), fadeOut: 0 })
      if (end > b) {
        const right = sliceEvent(e, b, end)
        if (e.start < a) {
          right.id = uid()
          right.fadeIn = 0
          if (e.groupId) {
            if (!rightGroups.has(e.groupId)) rightGroups.set(e.groupId, uid())
            right.groupId = rightGroups.get(e.groupId)!
          }
        }
        out.push(right)
      }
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
      let groupId = e.groupId
      if (groupId) {
        if (!regroup.has(groupId)) regroup.set(groupId, uid())
        groupId = regroup.get(groupId)!
      }
      out.push({ ...sliceEvent(e, e.start, t), fadeOut: 0 })
      const r = { ...sliceEvent(e, t, e.start + e.length), id: uid(), fadeIn: 0, groupId }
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
      if (side === 'start') return { ...sliceEvent(e, t, end), fadeIn: 0 }
      return { ...sliceEvent(e, e.start, t), fadeOut: 0 }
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
      return [sliceEvent(e, ns, ne)]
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
    // цветокоррекция у клипа одна (её настройки — в окне «Цветокоррекция»); второй экземпляр наложился бы на первый
    (e) => (e.kind !== 'video' || (type === 'grade' && e.fx.some((f) => f.type === 'grade')) ? e : { ...e, fx: [...e.fx, { id: uid(), type, amount: defaultFxAmount(type) } as Fx] }),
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

function resetSession() {
  return {
    sessionId: get().sessionId + 1,
    playing: false, playOrigin: 0, playRate: 1, loop: false,
    masterLevel: 1, masterMute: false, selectedTrackId: null, trimmer: null,
    gestureStart: null, lastEdit: null, clipboard: null, missingMedia: [],
    markerEdit: null, eventPropsId: null, motionTarget: null, fxTarget: null, afxTarget: null, speedTarget: null,
  }
}

export function newProject(settings: Partial<ProjectSettings> = {}) {
  set({
    ...resetSession(),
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
    nestStack: [],
    multicamMode: false,
  })
}

/**
 * Формат файла проекта JurasCodec (.jcproj) — JSON с версией схемы.
 * v1 — ранние сборки (без путей к медиа), v2 — текущий: пути к файлам, даты, версия программы.
 */
export const PROJECT_FORMAT = 'jurascodec-project'
// 3 — ключи Pan/Crop по группам параметров (частичные ключи), маска; 0.4.0 и старше такие файлы не поймут
export const PROJECT_VERSION = 3
export const PROJECT_EXT = 'jcproj'

type MediaRecord = Pick<MediaItem, 'id' | 'name' | 'kind' | 'size' | 'mime' | 'duration' | 'width' | 'height' | 'hasVideo' | 'hasAudio'> & {
  path?: string | null
}

export interface ProjectFile {
  format: typeof PROJECT_FORMAT
  version: 1 | 2 | 3
  app?: { name: 'JurasCodec'; version: string }
  created?: string
  modified?: string
  project: ProjectSettings
  doc: Doc
  media: MediaRecord[]
  masterLevel?: number
  masterMute?: boolean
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
    doc: rootDoc(),
    masterLevel: s.masterLevel,
    masterMute: s.masterMute,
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

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : [])

/** Проверка и дополнение структуры документа из файла: недостающие поля — значения по умолчанию, битые записи — отбрасываются. */
export function normalizeDoc(raw: Partial<Doc> | undefined): Doc {
  if (!raw || typeof raw !== 'object') throw new Error('Файл проекта повреждён: нет таймлайна')
  const tracks = arr<Partial<Track>>(raw.tracks)
    .filter((t) => t && typeof t.id === 'string' && (t.kind === 'video' || t.kind === 'audio'))
    .map((t, i) => {
      const base = makeTrack(t.kind!, i, t.name)
      return { ...base, ...t, level: num(t.level, 1), pan: num(t.pan, 0), height: num(t.height, base.height) } as Track
    })
  const trackIds = new Set(tracks.map((t) => t.id))
  const events = arr<Partial<TLEvent>>(raw.events)
    .filter((e) => e && typeof e.id === 'string' && trackIds.has(e.trackId as string) && num(e.length, 0) > 0)
    .map((e) =>
      ({
        ...makeEvent({ trackId: e.trackId!, kind: e.kind === 'audio' ? 'audio' : 'video', start: num(e.start, 0), length: num(e.length, 1) }),
        ...e,
        start: Math.max(0, num(e.start, 0)),
        offset: num(e.offset, 0),
        rate: e.rate === undefined ? undefined : num(e.rate, 0) > 0 ? e.rate : 1,
        speedEnv: e.speedEnv ? arr<EnvPoint>(e.speedEnv).filter((p) => p && Number.isFinite(p.t) && num(p.v, 0) > 0).sort((a, b) => a.t - b.t) : undefined,
        fadeIn: num(e.fadeIn, 0),
        fadeOut: num(e.fadeOut, 0),
        level: num(e.level, 1),
        fx: arr<Fx>(e.fx).filter((f) => f && typeof f.type === 'string'),
        panCrop: e.panCrop ? arr<Keyframe>(e.panCrop).filter((k) => k && Number.isFinite(k.t)) : undefined,
      }) as TLEvent,
    )
  let nests: Record<string, Nest> | undefined
  if (raw.nests && typeof raw.nests === 'object') {
    nests = {}
    for (const [id, n] of Object.entries(raw.nests)) {
      if (!n || typeof n !== 'object') continue
      const inner = normalizeDoc({ tracks: n.tracks, events: n.events })
      nests[id] = { id, name: typeof n.name === 'string' ? n.name : 'Вложенный', tracks: inner.tracks, events: inner.events }
    }
  }
  return {
    tracks,
    events,
    nests,
    markers: arr<Marker>(raw.markers).filter((m) => m && Number.isFinite(m.time)),
    regions: arr<Region>(raw.regions).filter((r) => r && Number.isFinite(r.start) && Number.isFinite(r.end)),
    buses: arr<Bus>(raw.buses)
      .filter((b) => b && typeof b.id === 'string')
      .map((b) => ({ ...b, name: b.name || 'Шина', level: num(b.level, 1), mute: !!b.mute, color: b.color || '#3fae7a' })),
    shorts: arr<ShortClip>(raw.shorts)
      .filter((c) => c && typeof c.id === 'string' && Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start)
      .map((c) => ({ ...c, name: c.name || 'Shorts', mode: c.mode === 'blur' || c.mode === 'fit' ? c.mode : 'fill', focus: num(c.focus, 0), zoom: num(c.zoom, 1), blur: num(c.blur, 24) })),
  }
}

/** Загрузить проект. Все медиа сначала офлайн — подключение выполняет reconnectProjectMedia(). */
export function load(file: ProjectFile, projectPath: string | null = null) {
  if (file?.format !== PROJECT_FORMAT) throw new Error('Это не файл проекта JurasCodec')
  if (file.version > PROJECT_VERSION) throw new Error('Проект создан в более новой версии JurasCodec — обновите программу')
  const project = file.project
  if (!project || typeof project.name !== 'string' || !Array.isArray(file.media) ||
      ![project.width, project.height, project.fps, project.sampleRate].every((x) => Number.isFinite(x) && x > 0) ||
      !Array.isArray(file.doc?.tracks) || !Array.isArray(file.doc.events)) {
    throw new Error('Файл проекта повреждён: проверьте настройки проекта, таймлайн и список медиа')
  }
  set({
    ...resetSession(),
    masterLevel: Math.max(0, Math.min(4, num(file.masterLevel, 1))),
    masterMute: file.masterMute === true,
    project,
    doc: normalizeDoc(file.doc),
    notes: typeof file.notes === 'string' ? file.notes : '',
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
    nestStack: [],
    multicamMode: false,
  })
}


// ================================================================ вложенные таймлайны

/** Открытый для правки вложенный таймлайн: что было снаружи и с чего начали. */
export interface NestFrame {
  nestId: string
  eventId: string
  name: string
  parentDoc: Doc
  entryDoc: Doc
  past: HistoryEntry[]
  future: HistoryEntry[]
  cursor: number
}

// Для проверки несохранённых правок повторное сворачивание того же документа должно дать ту же ссылку.
const folded = new WeakMap<Doc, { frame: NestFrame; doc: Doc }>()

/** Документ уровня выше с учётом правок внутри открытого вложенного таймлайна. */
function foldFrame(f: NestFrame, child: Doc): Doc {
  if (child === f.entryDoc) return f.parentDoc
  const cached = folded.get(child)
  if (cached?.frame === f) return cached.doc
  const n = f.parentDoc.nests?.[f.nestId]
  const doc = {
    ...f.parentDoc,
    nests: { ...(child.nests ?? f.parentDoc.nests), [f.nestId]: { id: f.nestId, name: n?.name ?? f.name, tracks: child.tracks, events: child.events } },
  }
  folded.set(child, { frame: f, doc })
  return doc
}

/** Корневой документ проекта (для сохранения), даже если открыт вложенный таймлайн. */
export function rootDoc(s = get()): Doc {
  let d = s.doc
  for (let i = s.nestStack.length - 1; i >= 0; i--) d = foldFrame(s.nestStack[i], d)
  return d
}

/** Свернуть выделенные события во вложенный таймлайн (одно событие на месте выделения). */
export function nestSelected(name = 'Вложенный') {
  const s = get()
  const ids = new Set(s.selectedIds)
  const sel = s.doc.events.filter((e) => ids.has(e.id))
  if (!sel.length) return null
  const t0 = Math.min(...sel.map((e) => e.start))
  const t1 = Math.max(...sel.map((e) => e.start + e.length))
  const trackIds = new Set(sel.map((e) => e.trackId))
  const nestTracks = s.doc.tracks.filter((t) => trackIds.has(t.id)).map((t) => ({ ...t, solo: false, mute: false }))
  const nid = uid()
  const nest: Nest = { id: nid, name, tracks: nestTracks, events: sel.map((e) => ({ ...e, start: e.start - t0, groupId: null })) }
  // родитель — на верхней дорожке выделения (видео предпочтительнее)
  const order = s.doc.tracks.map((t) => t.id)
  const host = [...s.doc.tracks].filter((t) => trackIds.has(t.id)).sort((a, b) => (a.kind === b.kind ? order.indexOf(a.id) - order.indexOf(b.id) : a.kind === 'video' ? -1 : 1))[0]
  const parent = makeEvent({ trackId: host.id, kind: host.kind, start: t0, length: t1 - t0, name, nestId: nid })
  commit(`Вложенный таймлайн «${name}»`, (d) => ({
    ...d,
    nests: { ...d.nests, [nid]: nest },
    events: [...d.events.filter((e) => !ids.has(e.id)), parent],
  }))
  set({ selectedIds: [parent.id] })
  return parent.id
}

/** Развернуть вложенное событие обратно в обычные события на новых дорожках. */
export function expandNest(eventId: string) {
  const s = get()
  const E = s.doc.events.find((e) => e.id === eventId)
  const n = E?.nestId ? s.doc.nests?.[E.nestId] : undefined
  const tr = E && s.doc.tracks.find((t) => t.id === E.trackId)
  if (!E || !n || !tr) return
  const idMap = new Map<string, string>()
  const fresh = (id: string) => {
    if (!idMap.has(id)) idMap.set(id, uid())
    return idMap.get(id)!
  }
  const m = mapNested(E, tr, n, fresh)
  const tracks = m.tracks
  commit('Развернуть вложенный', (d) => {
    const at = d.tracks.findIndex((t) => t.id === tr.id)
    return {
      ...d,
      tracks: [...d.tracks.slice(0, at), ...tracks, ...d.tracks.slice(at)],
      events: [...d.events.filter((e) => e.id !== eventId), ...m.events],
    }
  })
  set({ selectedIds: m.events.map((e) => e.id) })
}

/** Открыть вложенный таймлайн для правки (как отдельный проект; «Назад» возвращает в основной). */
export function enterNest(eventId: string) {
  const s = get()
  const E = s.doc.events.find((e) => e.id === eventId)
  const n = E?.nestId ? s.doc.nests?.[E.nestId] : undefined
  if (!E || !n) return
  const inner: Doc = { tracks: n.tracks, events: n.events, markers: [], regions: [], nests: s.doc.nests }
  const frame: NestFrame = { nestId: n.id, eventId, name: n.name, parentDoc: s.doc, entryDoc: inner, past: s.past, future: s.future, cursor: s.cursor }
  set({
    nestStack: [...s.nestStack, frame],
    doc: inner,
    past: [],
    future: [],
    selectedIds: [],
    timeSel: null,
    cursor: Math.max(0, s.cursor - E.start + E.offset),
    lastAction: `Вложенный: ${n.name}`,
  })
}

/** Вернуться из вложенного таймлайна; его правка — один шаг отмены снаружи. */
export function exitNest() {
  const s = get()
  const f = s.nestStack[s.nestStack.length - 1]
  if (!f) return
  const parent = foldFrame(f, s.doc)
  const changed = parent !== f.parentDoc
  set({
    nestStack: s.nestStack.slice(0, -1),
    doc: parent,
    past: changed ? [...f.past, { doc: f.parentDoc, label: `Правка вложенного «${f.name}»` }] : f.past,
    future: changed ? [] : f.future,
    selectedIds: [f.eventId],
    timeSel: null,
    cursor: f.cursor,
    lastAction: changed ? `Правка вложенного «${f.name}»` : 'Основной проект',
  })
}

// ================================================================ мультикамера

/** Событие с ракурсами: подставить ракурс i (источник и время внутри него). */
function withTake(e: TLEvent, i: number): TLEvent {
  const tk = e.takes?.[i]
  if (!tk) return e
  return { ...e, takeIndex: i, mediaId: tk.mediaId, offset: tk.offset + (e.start - tk.start), name: `Мультикамера: ${tk.name}` }
}

/**
 * Создать мультикамеру из выделенных видеособытий (уже синхронизированных): новая верхняя дорожка с одним
 * событием на весь общий диапазон, ракурсы — дубли события. Исходные видеодорожки выключаются, звук остаётся.
 */
export function createMulticam() {
  const s = get()
  const sel = s.doc.events.filter((e) => s.selectedIds.includes(e.id) && e.kind === 'video' && e.mediaId && !e.nestId)
  if (sel.length < 2) return false
  const order = s.doc.tracks.map((t) => t.id)
  sel.sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId) || a.start - b.start)
  const t0 = Math.min(...sel.map((e) => e.start))
  const t1 = Math.max(...sel.map((e) => e.start + e.length))
  const takes: Take[] = sel.map((e) => ({
    mediaId: e.mediaId!,
    name: mediaById(e.mediaId)?.name ?? e.name,
    start: e.start - e.offset / rateOf(e),
    offset: 0,
  }))
  const srcTracks = new Set(sel.map((e) => e.trackId))
  let id = ''
  commit('Мультикамера', (d0) => {
    const r = insertTrackDoc(d0, 'video', 'new:top')
    const base = makeEvent({ trackId: r.id, kind: 'video', start: t0, length: t1 - t0, takes })
    const ev = withTake(base, 0)
    id = ev.id
    return {
      ...r.doc,
      tracks: r.doc.tracks.map((t) => (t.id === r.id ? { ...t, name: 'Мультикамера' } : srcTracks.has(t.id) ? { ...t, mute: true } : t)),
      events: [...r.doc.events, ev],
    }
  })
  set({ selectedIds: [id], multicamMode: true })
  return true
}

/**
 * Клавиши 1–9 в режиме мультикамеры. Во время воспроизведения — разрез в позиции курсора и новый ракурс справа
 * (монтаж «вживую»); на паузе — смена ракурса события под курсором.
 */
export function multicamSwitch(i: number) {
  const s = get()
  const c = s.cursor
  const cands = s.doc.events.filter((e) => (e.takes?.length ?? 0) > i && c >= e.start && c < e.start + e.length)
  const e = cands.find((x) => s.selectedIds.includes(x.id)) ?? cands[0]
  if (!e || (e.takeIndex ?? 0) === i) return
  const label = `Ракурс ${i + 1}`
  const cut = q(c)
  if (!s.playing || cut - e.start < 0.5 / fps() || e.start + e.length - cut < 0.5 / fps()) {
    updateEvents([e.id], (x) => withTake(x, i), label)
    return
  }
  const left: TLEvent = { ...e, length: cut - e.start, fadeOut: 0 }
  const right = withTake({ ...e, id: uid(), start: cut, length: e.start + e.length - cut, fadeIn: 0 }, i)
  commit(label, (d) => ({ ...d, events: [...d.events.filter((x) => x.id !== e.id), left, right] }))
}

// ================================================================ синхронизация по звуку

const SYNC_RATE = 50 // точек огибающей в секунду

/** Огибающая звука события на шкале таймлайна (SYNC_RATE в секунду), из пиков медиа. */
function envelopeOf(e: TLEvent, maxSec: number): Float32Array | null {
  const m = mediaById(e.mediaId)
  if (!m?.peaks || !m.peaksRate) return null
  const n = Math.max(0, Math.floor(Math.min(e.length, maxSec) * SYNC_RATE))
  const out = new Float32Array(n)
  let prev = srcTime(e, 0) * m.peaksRate
  for (let i = 0; i < n; i++) {
    const next = srcTime(e, (i + 1) / SYNC_RATE) * m.peaksRate
    const from = Math.max(0, Math.floor(Math.min(prev, next)))
    const to = Math.max(from + 1, Math.floor(Math.max(prev, next)))
    prev = next
    let v = 0
    for (let k = from; k < to && k < m.peaks.length; k++) v = Math.max(v, m.peaks[k])
    out[i] = v
  }
  // начала звуков (рост огибающей) устойчивее к разной громкости и микрофонам
  for (let i = n - 1; i > 0; i--) out[i] = Math.max(0, out[i] - out[i - 1])
  if (n) out[0] = 0
  return out
}

/**
 * Сдвиг (в отсчётах огибающей) B относительно A, при котором звук совпадает лучше всего:
 * нормированная взаимная корреляция, перекрытие не меньше minOverlap отсчётов. Возвращает lag и оценку 0..1.
 */
export function bestLag(A: Float32Array, B: Float32Array, minOverlap: number): { lag: number; score: number } {
  let best = { lag: 0, score: -1 }
  for (let j = -A.length + minOverlap; j <= B.length - minOverlap; j++) {
    let sab = 0
    let saa = 0
    let sbb = 0
    const i0 = Math.max(0, -j)
    const i1 = Math.min(A.length, B.length - j)
    for (let i = i0; i < i1; i++) {
      const a = A[i]
      const b = B[i + j]
      sab += a * b
      saa += a * a
      sbb += b * b
    }
    const sc = saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : 0
    if (sc > best.score) best = { lag: j, score: sc }
  }
  return best
}

/**
 * Синхронизация по звуку: первое выделенное событие (по порядку дорожек) — опорное, остальные сдвигаются так,
 * чтобы звук совпал. Вместе с событием сдвигается его группа (видео + звук одного файла).
 * Возвращает число сдвинутых событий и оценки совпадения.
 */
export function syncByAudio(): { moved: number; scores: number[] } {
  const s = get()
  const order = s.doc.tracks.map((t) => t.id)
  const sel = s.doc.events
    .filter((e) => s.selectedIds.includes(e.id) && mediaById(e.mediaId)?.peaks)
    .sort((a, b) => order.indexOf(a.trackId) - order.indexOf(b.trackId) || a.start - b.start)
  // по одному событию на источник (видео и его звук — один и тот же файл)
  const seen = new Set<string>()
  const uniq = sel.filter((e) => (seen.has(e.mediaId!) ? false : (seen.add(e.mediaId!), true)))
  if (uniq.length < 2) return { moved: 0, scores: [] }
  const ref = uniq[0]
  const A = envelopeOf(ref, 60)!
  const shifts = new Map<string, number>()
  const scores: number[] = []
  for (const e of uniq.slice(1)) {
    const B = envelopeOf(e, 600)
    if (!B || !A.length) continue
    const { lag, score } = bestLag(A, B, Math.min(A.length, B.length, 3 * SYNC_RATE))
    scores.push(score)
    // A[i] (время ref.start + i/R) совпадает с B[i + lag] (время e.start + (i + lag)/R)
    const shift = ref.start - e.start - lag / SYNC_RATE
    const groupIds = e.groupId ? s.doc.events.filter((x) => x.groupId === e.groupId).map((x) => x.id) : [e.id]
    // события того же файла, выделенные отдельно, двигаются вместе
    for (const x of s.doc.events) if (x.mediaId === e.mediaId && s.selectedIds.includes(x.id)) groupIds.push(x.id)
    for (const id of groupIds) shifts.set(id, shift)
  }
  if (!shifts.size) return { moved: 0, scores }
  commit('Синхронизация по звуку', (d) => ({
    ...d,
    events: d.events.map((x) => (shifts.has(x.id) ? { ...x, start: Math.max(0, x.start + shifts.get(x.id)!) } : x)),
  }))
  return { moved: shifts.size, scores }
}
