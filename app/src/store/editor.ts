import { create } from 'zustand'
import { emptyLibrary, libraryEntries, normalizeLibrary, pruneLibrary } from '@/lib/library'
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
  MediaLibrary,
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
import { mapNested, validateNests } from '@/lib/flatten'
import { validateProject } from '@/lib/validateProject'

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
  removedMedia?: { item: MediaItem; index: number }[]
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
  editTool: import('@/lib/editTools').EditTool
  rippleScope: 'tracks' | 'markers' | 'all'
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

  pasteOptionsOpen:boolean
  shortcutsOpen: boolean
  propsOpen: boolean
  gotoOpen: boolean
  aboutOpen: boolean
  updateOpen: boolean
  startOpen: boolean
  dirty: boolean
  /** последняя правка для post-edit ripple (F): дорожки, место и величина сдвига */
  lastEdit: { trackIds: string[]; at: number; delta: number } | { removed: RemovedSpan[] } | null
  savePrompt: { action: string; resolve: (a: 'save' | 'discard' | 'cancel') => void } | null
  startCancelable: boolean
  projectPath: string | null
  projectCreated: string | null
  missingMedia: string[]
  updateFound: UpdateInfo | null
  updateInstalled: UpdateInfo | null
  showEnvelopes: boolean
  renderOpen: boolean
  renderToTrack: boolean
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
  autoRipple: false, editTool:'normal', rippleScope:'tracks',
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

  pasteOptionsOpen:false,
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
  updateInstalled: null,
  showEnvelopes: true,
  renderOpen: false, renderToTrack:false,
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

function selectionIn(s: EditorState, doc: Doc) {
  const ids = s.selectedIds.length || s.fxTarget ? new Set(doc.events.map((e) => e.id)) : null
  const fx=s.fxTarget
  return {
    fxTarget:fx && (fx.startsWith('track:') ? doc.tracks.some(t=>t.id===fx.slice(6)) : ids?.has(fx)) ? fx : null,
    selectedIds: ids && !s.selectedIds.every((id) => ids.has(id)) ? s.selectedIds.filter((id) => ids.has(id)) : s.selectedIds,
    selectedTrackId: s.selectedTrackId && doc.tracks.some((t) => t.id === s.selectedTrackId) ? s.selectedTrackId : null,
  }
}

/** Атомарная правка документа с записью в историю. */
export function commit(label: string, recipe: (d: Doc) => Doc) {
  const s = get()
  const next = recipe(s.doc)
  if (next === s.doc) return
  set({
    doc: next,
    ...selectionIn(s, next),
    lastEdit: null,
    past: trimHistory([...s.past, { doc: s.doc, label }]),
    future: [],
    lastAction: label,
  })
}

/** Начало жеста (перетаскивание): изменения идут «вживую», в историю — один шаг. */
export function beginGesture() {
  set({ gestureStart: get().doc, lastEdit: null })
}
export function liveUpdate(recipe: (d: Doc) => Doc) {
  set({ doc: recipe(get().doc) })
}
export function cancelGesture(original = get().gestureStart) {
  const s = get()
  if (original && s.gestureStart === original) set({ doc: original, gestureStart:null, ...selectionIn(s, original) })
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
  const media = prev.removedMedia ? [...s.media] : s.media
  for (const { item, index } of prev.removedMedia ?? []) {
    if (!media.some((m) => m.id === item.id)) media.splice(index, 0, item)
  }
  set({
    doc: prev.doc,
    media,
    ...selectionIn(s, prev.doc),
    lastEdit: null,
    past: s.past.slice(0, -1),
    future: [{ ...prev, doc: s.doc }, ...s.future],
    lastAction: `Отменено: ${prev.label}`,
  })
}

export function redo() {
  const s = get()
  const next = s.future[0]
  if (!next) return
  set({
    doc: next.doc,
    media: next.removedMedia ? s.media.filter((m) => !next.removedMedia!.some(({ item }) => item.id === m.id)) : s.media,
    ...selectionIn(s, next.doc),
    lastEdit: null,
    past: [...s.past, { ...next, doc: s.doc }],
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

const mediaIndexes=new WeakMap<MediaItem[],Map<string,MediaItem>>()
export function mediaById(id: string | null) {
  if(!id)return undefined
  const media=get().media
  if(media.length<64)return media.find(m=>m.id===id)
  let mediaIndex=mediaIndexes.get(media)
  if(!mediaIndex){
    mediaIndex=new Map(media.map(m=>[m.id,m]))
    mediaIndexes.set(media,mediaIndex)
  }
  return mediaIndex.get(id)
}

/** Учитываем только достижимые сцены. Определения после разворачивания могут остаться в словаре. */
export function usesMedia(id: string, doc = rootDoc()) {
  const seen = new Set<string>()
  const visit = (part: Pick<Doc, 'events' | 'shorts'>): boolean => {
    if (part.shorts?.some((c) => c.banner?.mediaId === id || c.banner?.voice?.mediaId === id)) return true
    for (const e of part.events) {
      if (e.mediaId === id || e.takes?.some((take) => take.mediaId === id)) return true
      if (e.nestId && !seen.has(e.nestId)) {
        seen.add(e.nestId)
        const inner = doc.nests?.[e.nestId]
        if (inner && visit(inner)) return true
      }
    }
    return false
  }
  return visit(doc)
}

/** Медиатека и ссылки удаляются одним действием. В историю попадают только удалённые записи. */
export function removeProjectMedia(ids: string[], offlineOnly = false) {
  const s = get()
  const removedMedia = s.media.flatMap((item, index) =>
    ids.includes(item.id) && (offlineOnly ? item.status === 'offline' : item.status !== 'loading' && !usesMedia(item.id, rootDoc(s)))
      ? [{ item, index }] : [])
  if (!removedMedia.length) return false
  const gone = new Set(removedMedia.map(({ item }) => item.id))
  const keep = (e: TLEvent) => !e.mediaId || !gone.has(e.mediaId)
  const clean = <T extends Doc | Nest>(d: T): T => ({
    ...d,
    events: d.events.filter(keep).map((e) => {
      if (!e.takes?.some((tk) => gone.has(tk.mediaId))) return e
      const active = e.takes[e.takeIndex ?? 0]
      const takes = e.takes.filter((tk) => !gone.has(tk.mediaId))
      return { ...e, takes, takeIndex: Math.max(0, takes.indexOf(active)) }
    }),
    shorts: d.shorts?.map((c) => {
      const b = c.banner
      if (!b) return c
      const voice = b.voice?.mediaId && gone.has(b.voice.mediaId) ? { ...b.voice, mediaId: undefined } : b.voice
      return { ...c, banner: { ...b, mediaId: b.mediaId && gone.has(b.mediaId) ? undefined : b.mediaId, voice } }
    }),
  })
  const cleaned = offlineOnly ? clean(s.doc) : s.doc.nests ? {...s.doc} : s.doc
  const doc = cleaned.library ? { ...cleaned, library:pruneLibrary(cleaned.library,gone) } : cleaned
  if (doc.nests) doc.nests = Object.fromEntries(Object.entries(doc.nests).map(([id, n]) => [id, clean(n)]))
  const label = offlineOnly ? 'Удаление отсутствующих медиа' : 'Удаление из медиатеки'
  set({
    doc, ...selectionIn(s, doc), lastAction: label, lastEdit: null,
    media: s.media.filter((m) => !gone.has(m.id)),
    past: trimHistory([...s.past, { doc: s.doc, label, removedMedia }]), future: [],
    trimmer: s.trimmer && gone.has(s.trimmer.mediaId) ? null : s.trimmer,
    clipboard: s.clipboard?.events.some((e) => !keep(e)) ? null : s.clipboard,
  })
  return true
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
  const out = new Set(ids)
  const groups = new Set(doc.events.filter((e) => out.has(e.id) && e.groupId).map((e) => e.groupId))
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

export function moveTrack(id:string, index:number, live=false) {
  const change = (d:Doc)=>{
    const from = d.tracks.findIndex(t=>t.id===id)
    const to = Math.max(0,Math.min(index,d.tracks.length-1))
    if(from<0 || from===to)return d
    const tracks=d.tracks.slice()
    tracks.splice(to,0,tracks.splice(from,1)[0])
    return {...d,tracks}
  }
  if(live) liveUpdate(change)
  else commit('Перемещение дорожки',change)
}

export function duplicateTrack(id:string) {
  const source = get().doc.tracks.find(t=>t.id===id)
  if(!source) return
  const name=source.name || (source.kind==='video'?'Видео':'Аудио')
  const track={...source,id:uid(),name:name+' · копия',videoFx:source.videoFx?.map(f=>({...f,id:uid()})),afx:source.afx?.map(f=>({...f,id:uid()}))}
  const groups = new Map<string,string>()
  commit('Дублирование дорожки',d=>{
    const index=d.tracks.indexOf(source)+1
    const clips=d.events.filter(e=>e.trackId===id).map(e=>{
      if(e.groupId && !groups.has(e.groupId))groups.set(e.groupId,uid())
      return {...e,id:uid(),trackId:track.id,groupId:e.groupId?groups.get(e.groupId)!:null,fx:e.fx.map(f=>({...f,id:uid()}))}
    })
    return {...d,tracks:[...d.tracks.slice(0,index),track,...d.tracks.slice(index)],events:[...d.events,...clips]}
  })
  set({ selectedTrackId:track.id })
  return track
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

export function editLibrary(label:string, change:(library:MediaLibrary)=>MediaLibrary) {
  commit(label,d=>({...d,library:change(d.library??emptyLibrary)}))
}

export function saveSubclip(name?:string) {
  const {trimmer:t,doc}=get()
  if(!t || !(t.out>t.in) || t.in<0)return
  const m=mediaById(t.mediaId)
  if(!m || m.kind==='image' || t.out>m.duration+1e-6)return
  const next={ ...t,id:uid(),name:name?.trim() || m.name+' · '+((doc.library?.ranges.filter(a=>a.mediaId===m.id).length??0)+1) }
  editLibrary('Сохранение фрагмента',l=>({...l,ranges:[...l.ranges,next]}))
  return next
}

export function placeMedia(mediaId: string, at: number, trackId?: string|null, range?:{in:number;out:number}) {
  placeSequence([mediaId], at, trackId, range)
}

/** Обрабатываем весь набор одной транзакцией. Квантование отдельных
 * начал создавало короткие дубли звука на стыках дробных длительностей. */
export function placeSequence(ids:string[], at:number, trackId?:string|null, range?:{in:number;out:number}){
  if(!ids.length || !Number.isFinite(at))return
  const s=get()
  const entries=libraryEntries(s.media,s.doc.library)
  const ready=ids.flatMap(id=>{
    const row=entries.get(id)
    if(!row || row.item.status!=='ready')return []
    const {item:m}=row
    const excerpt=range??row.range
    const offset=excerpt && m.kind!=='image'?excerpt.in:0
    const length=excerpt?excerpt.out-excerpt.in:m.kind==='image'?5:m.duration
    if(!Number.isFinite(offset+length)||length<=0||offset<0||m.kind!=='image' && offset+length>m.duration+1e-6)return []
    return [{...row,length,offset}]
  })
  if(!ready.length)return
  const created:TLEvent[]=[]
  commit(ready.length===1?'Добавление «'+ready[0].name+'»':'Добавление файлов · '+ready.length,d0=>{
    let d=d0
    let start=q(Math.max(0,at))
    const targets:Partial<Record<TrackKind,string>>={}
    for(const {item:m,name,offset,length} of ready) {
      const groupId=m.hasVideo && m.hasAudio?uid():null
      for(const kind of ['video','audio'] as const) {
        if(kind==='video' ? !m.hasVideo && m.kind!=='image' : !m.hasAudio)continue
        const target=ensureTrack(d,kind,targets[kind]??trackId)
        d=target.doc
        targets[kind]=target.id
        created.push(makeEvent({trackId:target.id,kind,mediaId:m.id,name,start,length,offset,groupId}))
      }
      start+=length
    }
    return created.length?{...d,events:[...d.events,...created]}:d0
  })
  if(created.length)set({selectedIds:created.map(e=>e.id)})
}

/** Рендер содержит уже сведённые дорожки. Повторный микс с оригиналом
 * дал бы эхо или удвоение амплитуды, поэтому дубль звука изначально выключен. */
export function addRenderedTrack(mediaId:string,at:number,duration:number) {
  const m=mediaById(mediaId)
  if(!m || m.status!=='ready' || !m.hasVideo || !(duration>0) || !Number.isFinite(at))return false
  const length=Math.min(m.duration,duration)
  if(!(length>0) || !Number.isFinite(length))return false
  const tracks=get().doc.tracks
  const v=makeTrack('video',tracks.length,'Рендер · '+m.name)
  const a=makeTrack('audio',tracks.length+1,'Микс · '+m.name)
  const groupId=m.hasAudio?uid():null
  const common={start:Math.max(0,at),length,mediaId,name:m.name,groupId}
  const video=makeEvent({...common,kind:'video',trackId:v.id})
  const audio=makeEvent({...common,kind:'audio',trackId:a.id})
  commit('Рендер на новую дорожку',d=>({
    ...d,tracks:[v,...d.tracks,...(m.hasAudio?[{...a,mute:true}]:[])],
    events:[...d.events,video,...(m.hasAudio?[audio]:[])],
  }))
  set({ selectedIds:[video.id,...(m.hasAudio?[audio.id]:[])],selectedTrackId:v.id })
  return true
}

/** Диапазон выделения, иначе от курсора до конца проекта. Дорожки выше сохраняют исходный цвет. */
export function insertAdjustment() {
  const {doc,cursor,timeSel,selectedTrackId}=get()
  const above=Math.max(0,doc.tracks.findIndex(t=>t.id===selectedTrackId&&t.kind==='video'))
  const tr={...makeTrack('video',doc.tracks.length,'Коррекция'),color:'#9b6ad3'}
  const start=timeSel?.start??cursor
  const length=timeSel?timeSel.end-start:projectEnd(doc)-start
  const e=makeEvent({trackId:tr.id,kind:'video',name:'Корректирующий слой',adjustment:true,
    start,length:length>0?length:5})
  commit(e.name,d=>({...d,tracks:[...d.tracks.slice(0,above),tr,...d.tracks.slice(above)],events:[...d.events,e]}))
  set({selectedIds:[e.id],selectedTrackId:tr.id,fxTarget:e.id,focusedArea:'timeline'})
  if(cursor<start||cursor>=start+e.length)setCursor(start,{keepSel:true})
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
export function placeSubtitles(items: { start: number; end: number; text: string }[], bounds?: { start: number; end: number }) {
  const rows = items.map((it) => {
    const start = Math.max(bounds?.start ?? 0, q(it.start))
    const end = Math.min(bounds?.end ?? Infinity, Math.max(start + frame(), q(it.end)))
    return { ...it, start, end }
  }).filter((it) => it.end > it.start)
  if (!rows.length) return
  commit(`Субтитры (${items.length})`, (d0) => {
    const r = insertTrackDoc(d0, 'video', 'new:top')
    const doc = { ...r.doc, tracks: r.doc.tracks.map((t) => (t.id === r.id ? { ...t, name: 'Субтитры' } : t)) }
    const evs = rows.map((it) =>
      makeEvent({
        trackId: r.id,
        kind: 'video',
        name: it.text.split('\n')[0].slice(0, 40),
        start: it.start,
        length: it.end - it.start,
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

type RemovedSpan = Pick<TLEvent, 'trackId' | 'start' | 'length'>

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
  commit(scope === 'all' ? 'Риппл всех дорожек' : 'Риппл после правки', (d) => {
    if ('removed' in e) return rippleRemoved(d, e.removed, scope)
    return ripple(d, scope === 'all' ? 'all' : new Set(e.trackIds), e.at, e.delta, scope !== 'tracks')
  })
  set({ lastEdit: null })
}

// Перекрывающиеся фрагменты занимают на шкале общий интервал. Зазоры между ними не удаляем.
function rippleRemoved(doc: Doc, removed: RemovedSpan[], scope: 'tracks' | 'markers' | 'all') {
  const intervals = (spans: RemovedSpan[]) => {
    const merged: { start: number; end: number }[] = []
    for (const e of [...spans].sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1)
      const end = e.start + e.length
      if (last && last.end >= e.start - 1e-6) last.end = Math.max(last.end, end)
      else merged.push({ start: e.start, end })
    }
    return merged.reverse()
  }
  if (scope !== 'all') {
    for (const id of new Set(removed.map((e) => e.trackId))) {
      for (const span of intervals(removed.filter((e) => e.trackId === id))) {
        doc = ripple(doc, new Set([id]), span.end, span.start - span.end)
      }
    }
  }
  if (scope !== 'tracks') {
    for (const span of intervals(removed)) doc = ripple(doc, scope === 'all' ? 'all' : new Set(), span.end, span.start - span.end, true)
  }
  return doc
}

export function ripple(d: Doc, trackIds: Set<string> | 'all', from: number, delta: number, moveMarks = trackIds === 'all', skip?: Set<string>): Doc {
  const shift = (t: number) => t >= from - 1e-6 ? Math.max(0, t + delta) : delta < 0 ? Math.min(t, Math.max(0, from + delta)) : t
  return {
    ...d,
    events: d.events.map((e) =>
      !skip?.has(e.id) && (trackIds === 'all' || trackIds.has(e.trackId)) && e.start >= from - 1e-6
        ? { ...e, start: Math.max(0, e.start + delta) }
        : e,
    ),
    markers: moveMarks ? d.markers.map((m) => ({ ...m, time: shift(m.time) })) : d.markers,
    regions: moveMarks ? d.regions.map((r) => ({ ...r, start: shift(r.start), end: shift(r.end) })).filter((r) => r.end > r.start) : d.regions,
    // точки огибающих сдвигаются вместе с событиями
    tracks: d.tracks.map((t) => {
      if (trackIds !== "all" && !trackIds.has(t.id)) return t
      const sh = (env?: EnvPoint[] | null) => env?.filter((p) => p.t < from + delta - 1e-6 || p.t >= from - 1e-6).map((p) => ({ ...p, t: shift(p.t) }))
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
  const removed = s.doc.events.filter((e) => ids.has(e.id)).map(({ trackId, start, length }) => ({ trackId, start, length }))
  if (!removed.length) return
  commit('Удаление', (d) => {
    const next = { ...d, events: d.events.filter((e) => !ids.has(e.id)) }
    return s.autoRipple ? rippleRemoved(next, removed, s.rippleScope) : next
  })
  set({ selectedIds: [], lastEdit: s.autoRipple ? null : { removed } })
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
      if (e.start < a) out.push({ ...sliceEvent(e, e.start, a), fadeOut: 0, manualFadeOut:false })
      if (end > b) {
        const right = sliceEvent(e, b, end)
        if (e.start < a) {
          right.id = uid()
          right.fadeIn = 0
          right.manualFadeIn = false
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
      out.push({ ...sliceEvent(e, e.start, t), fadeOut: 0, manualFadeOut:false })
      const r = { ...sliceEvent(e, t, e.start + e.length), id: uid(), fadeIn: 0, manualFadeIn:false, groupId }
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
      if (side === 'start') return { ...sliceEvent(e, t, end), fadeIn: 0, manualFadeIn:false }
      return { ...sliceEvent(e, e.start, t), fadeOut: 0, manualFadeOut:false }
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
  const selected = new Set(ids)
  const first = get().doc.events.reduce((t, e) => selected.has(e.id) ? Math.min(t, e.start) : t, Infinity)
  const delta = Math.max(-first, dt)
  if (Number.isFinite(first) && delta) updateEvents(ids, (e) => ({ ...e, start: e.start + delta }), 'Сдвиг событий')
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
  if(cb.events.some(e=>e.nestId)){
    try{validateNests({events:[...s.doc.events,...cb.events],nests:s.doc.nests},s.nestStack.map(n=>n.nestId))}
    catch(error){void import('sonner').then(({toast})=>toast.error((error as Error).message));return}
  }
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
    const replacements = new Map<string, string>()
    for (const e of fresh) {
      if (trackIds.has(e.trackId)) continue
      if (!replacements.has(e.trackId)) {
        const r = insertTrackDoc(d, e.kind, 'new:bottom')
        d = r.doc
        replacements.set(e.trackId, r.id)
      }
      e.trackId = replacements.get(e.trackId)!
    }
    return { ...d, events: [...d.events, ...fresh] }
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

export type FxOwner=Pick<TLEvent,'id'|'start'|'length'|'name'|'fx'>&{trackFx?:boolean}

export function changeVideoFx(owner:FxOwner,change:(chain:Fx[])=>Fx[],label?:string){
  if(owner.trackFx){
    const tr=get().doc.tracks.find(t=>t.id===owner.id&&t.kind==='video')
    if(tr)updateTrack(tr.id,{videoFx:change(tr.videoFx??[])},label)
  }else updateEvents([owner.id],x=>({...x,fx:change(x.fx)}),label)
}
export function attachVideoFx(owner:FxOwner,type:FxType){
  if(!owner.trackFx)return addFx([owner.id],type)
  if(type==='grade'&&owner.fx.some(f=>f.type==='grade'))return
  changeVideoFx(owner,list=>[...list,{id:uid(),type,amount:defaultFxAmount(type)}],'Эффект видеодорожки')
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
        ? { ...e, fadeInType: type, manualFadeIn:false, fadeIn: e.fadeIn || Math.min(1, e.length / 2) }
        : { ...e, fadeOutType: type, manualFadeOut:false, fadeOut: e.fadeOut || Math.min(1, e.length / 2) },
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
    masterLevel: 1, masterMute: false, autoCrossfade:true, editTool:'normal' as const, selectedTrackId: null, trimmer: null,
    gestureStart: null, lastEdit: null, clipboard: null, missingMedia: [],
    renderOpen:false, renderToTrack:false,pasteOptionsOpen:false,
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
  autoCrossfade?: boolean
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
    autoCrossfade:s.autoCrossfade,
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
      return { ...base, ...t, level:Math.max(0,num(t.level,1)), pan:Math.min(1,Math.max(-1,num(t.pan,0))),
        height:Math.max(36,Math.min(300,num(t.height,base.height))),
        levelEnv:t.levelEnv?.slice().sort((a,b)=>a.t-b.t),panEnv:t.panEnv?.slice().sort((a,b)=>a.t-b.t) } as Track
    })
  const trackIds = new Map(tracks.map(t=>[t.id,t.kind]))
  const events = arr<Partial<TLEvent>>(raw.events)
    .filter((e) => e && typeof e.id === 'string' && trackIds.has(e.trackId as string) && num(e.length, 0) > 0)
    .map((e) =>
      ({
        ...makeEvent({ trackId: e.trackId!, kind: trackIds.get(e.trackId!)!, start: num(e.start, 0), length: num(e.length, 1) }),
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
    nests = Object.create(null) as Record<string,Nest>
    for (const [id, n] of Object.entries(raw.nests)) {
      if (!n || typeof n !== 'object') continue
      const { tracks, events, markers, regions, shorts } = normalizeDoc({
        tracks: n.tracks, events: n.events, markers: n.markers, regions: n.regions, shorts: n.shorts,
      })
      nests[id] = { id, name: typeof n.name === 'string' ? n.name : 'Вложенный', tracks, events, markers, regions, shorts }
    }
  }
  return {
    tracks,
    events,
    nests,
    library:normalizeLibrary(raw.library),
    markers: arr<Marker>(raw.markers).filter((m) => m && Number.isFinite(m.time)).sort((a,b)=>a.time-b.time),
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
  validateProject(file)
  const doc=normalizeDoc(file.doc)
  validateNests(doc)
  set({
    ...resetSession(),
    masterLevel: Math.max(0, Math.min(4, num(file.masterLevel, 1))),
    masterMute: file.masterMute === true,
    autoCrossfade:file.autoCrossfade !== false,
    project,
    doc,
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
  entryMedia: MediaItem[]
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
  const { tracks, events, markers, regions, shorts } = child
  const doc = {
    ...f.parentDoc,
    buses: child.buses,
    library: child.library,
    nests: { ...(child.nests ?? f.parentDoc.nests), [f.nestId]: { id: f.nestId, name: n?.name ?? f.name, tracks, events, markers, regions, shorts } },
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
  const nid = uid()
  // родитель — на верхней дорожке выделения (видео предпочтительнее)
  const order = s.doc.tracks.map((t) => t.id)
  const host = [...s.doc.tracks].filter((t) => trackIds.has(t.id)).sort((a, b) => (a.kind === b.kind ? order.indexOf(a.id) - order.indexOf(b.id) : a.kind === 'video' ? -1 : 1))[0]
  // Уровень и движение родителя уже применяет mapNested. Остальные дорожки сохраняют свои настройки.
  const local = (env?: EnvPoint[] | null) => env?.map((p) => ({ ...p, t: p.t - t0 }))
  const nestTracks = s.doc.tracks.filter((t) => trackIds.has(t.id)).map((t) => ({
    ...t, solo: false, mute: t.id === host.id ? false : t.mute,
    level: t.id === host.id ? 1 : t.level, motion: t.id === host.id ? undefined : t.motion,
    levelEnv: local(t.levelEnv), panEnv: local(t.panEnv),
  }))
  const nest: Nest = { id: nid, name, tracks: nestTracks, events: sel.map((e) => ({ ...e, start: e.start - t0 })) }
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
  if (s.nestStack.some((f) => f.nestId === n.id)) return
  const inner: Doc = {
    tracks: n.tracks, events: n.events, markers: n.markers ?? [], regions: n.regions ?? [], shorts: n.shorts,
    nests: s.doc.nests, buses: s.doc.buses, library: s.doc.library,
  }
  const cursor = Math.max(0, srcTime(E, s.cursor - E.start))
  const frame: NestFrame = { nestId: n.id, eventId, name: n.name, parentDoc: s.doc, entryDoc: inner, entryMedia: s.media, past: s.past, future: s.future, cursor: s.cursor }
  set({
    nestStack: [...s.nestStack, frame],
    doc: inner,
    past: [],
    future: [],
    selectedIds: [],
    timeSel: null,
    playing: false, playRate: 1, playOrigin: cursor, cursor, selectedTrackId: null, lastEdit: null,
    lastAction: `Вложенный: ${n.name}`,
  })
}

/** Вернуться из вложенного таймлайна; его правка — один шаг отмены снаружи. */
export function exitNest() {
  const s = get()
  const f = s.nestStack[s.nestStack.length - 1]
  if (!f) return
  const parent = foldFrame(f, s.doc)
  const remaining = new Set(s.media.map(m => m.id))
  const removedMedia = f.entryMedia.flatMap((item, index) => remaining.has(item.id) ? [] : [{ item, index }])
  const changed = parent !== f.parentDoc || removedMedia.length > 0
  set({
    nestStack: s.nestStack.slice(0, -1),
    doc: parent,
    past: changed ? trimHistory([...f.past, { doc: f.parentDoc, label: `Правка вложенного «${f.name}»`, removedMedia: removedMedia.length ? removedMedia : undefined }]) : f.past,
    future: changed ? [] : f.future,
    selectedIds: [f.eventId],
    timeSel: null,
    playing: false, playRate: 1, playOrigin: f.cursor, cursor: f.cursor, selectedTrackId: null, lastEdit: null,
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
  const left: TLEvent = { ...e, length: cut - e.start, fadeOut: 0, manualFadeOut:false }
  const right = withTake({ ...e, id: uid(), start: cut, length: e.start + e.length - cut, fadeIn: 0, manualFadeIn:false }, i)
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
