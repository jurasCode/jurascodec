import { flatDoc } from '@/lib/flatten'
import { useEditor } from '@/store/editor'
import type { Doc } from '@/store/types'

// Solo действует отдельно на видео и звук. Выключенные слои не должны тянуть декодеры и LUT.
const enabled = new WeakMap<Doc, Set<string>>()
export function activeTracks(doc: Doc) {
  let ids = enabled.get(doc)
  if (!ids) {
    const solo = new Set(doc.tracks.filter((t) => t.solo).map((t) => t.kind))
    const muted = new Set(doc.buses?.filter((b) => b.mute).map((b) => b.id))
    ids = new Set(doc.tracks.filter((t) =>
      !t.mute && (t.solo || !solo.has(t.kind)) && !(t.kind === 'audio' && t.busId && muted.has(t.busId)),
    ).map((t) => t.id))
    enabled.set(doc, ids)
  }
  return ids
}

export function renderEvents(raw: Doc, start: number, end: number, video: boolean, audio: boolean) {
  const doc = flatDoc(raw)
  const tracks = activeTracks(doc)
  return doc.events.filter((e) => (e.kind === 'video' ? video : audio) && tracks.has(e.trackId)
    && !e.mute && e.start < end && e.start + e.length > start)
}

/** Проверяем и состояние проекта, и файлы на диске: диск могли отключить уже после импорта. */
export async function checkRenderInputs(raw: Doc, start: number, end: number, video: boolean, audio: boolean) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error('Проверьте границы экспорта')
  const s = useEditor.getState()
  const events = renderEvents(raw, start, end, video, audio && !s.masterMute)
  const files = new Map<string, string>()
  const missing = new Set<string>()
  const media = new Map(s.media.map((m) => [m.id, m]))
  for (const e of events) {
    if (e.gen || e.adjustment) continue
    const m = e.mediaId && media.get(e.mediaId)
    if (!m || m.status !== 'ready' || !m.url) missing.add((m && m.name) || e.name || e.mediaId || e.id)
    else if (m.path) files.set(m.path, m.name)
  }
  if (files.size) {
    const { invoke } = await import('@tauri-apps/api/core')
    const paths = [...files.keys()]
    const sizes = await invoke<(number | null)[]>('stat_paths', { paths })
    paths.forEach((p, i) => { if (!sizes[i]) missing.add(files.get(p)!) })
  }
  if (s.sessionId !== useEditor.getState().sessionId) throw new Error('Проект сменился во время подготовки экспорта')
  if (missing.size) throw new Error(`Нет доступа к исходным файлам. Подключите их или выключите клипы. ${[...missing].join(', ')}`)
  return events
}

/** Повторная сверка непосредственно перед публикацией. Сбой оставляет старый файл на месте. */
export async function renderGuard(raw:Doc, start:number, end:number, video:boolean, audio:boolean) {
  const state=useEditor.getState()
  const events=renderEvents(raw,start,end,video,audio&&!state.masterMute)
  const ids=new Set(events.map(e=>e.mediaId))
  const media=state.media.filter(m=>ids.has(m.id) && m.status==='ready' && m.url)
  const paths=new Set(media.flatMap(m=>m.path?[m.path]:[]))
  const luts=new Set<string>()
  for(const e of events)for(const f of e.fx){
    if(f.type!=='lut')continue
    for(const file of [f.params?.file,...(f.keys??[]).map(k=>k.params?.file)]){
      if(typeof file!=='string'||!file.startsWith('/'))continue
      luts.add(file)
      paths.add(file)
    }
  }
  const files=[...paths]
  const read=async()=>{
    if(!files.length)return []
    const {invoke}=await import('@tauri-apps/api/core')
    const result=await invoke<(string|null)[]>('source_versions',{paths:files})
    if(!Array.isArray(result)||result.length!==files.length)throw new Error('Не удалось проверить исходные файлы')
    const index=result.findIndex(v=>!v)
    if(index>=0)throw new Error((luts.has(files[index])?'Недоступен файл LUT · ':'Файл недоступен · ')+files[index])
    return result
  }
  const check=()=>{
    const s=useEditor.getState()
    if(s.sessionId!==state.sessionId || s.doc!==state.doc || s.project!==state.project ||
      s.autoCrossfade!==state.autoCrossfade || s.masterMute!==state.masterMute || s.masterLevel!==state.masterLevel)
      throw new Error('Параметры проекта изменились во время рендера')
    const current=new Map(s.media.map(m=>[m.id,m]))
    for(const m of media){
      const next=current.get(m.id)
      if(!next || next.path!==m.path || next.url!==m.url || next.status!==m.status)throw new Error('Источник изменился · '+m.name)
    }
  }
  const before=await read()
  check()
  return async()=>{
    const after=await read()
    check()
    const changed=after.findIndex((v,i)=>v!==before[i])
    if(changed>=0)throw new Error('Исходный файл изменился во время рендера · '+files[changed])
  }
}
