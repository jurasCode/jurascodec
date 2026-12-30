import type { MediaLibrary, MediaItem, MediaRange } from '@/store/types'

export const emptyLibrary:MediaLibrary={bins:[],favorites:[],ranges:[]}
export type LibraryEntry={id:string; item:MediaItem; range?:MediaRange; name:string}
export const entryDuration = (e:LibraryEntry) => e.range ? e.range.out-e.range.in : e.item.kind==='image'?5:e.item.duration

export function libraryEntries(media:MediaItem[],library=emptyLibrary) {
  const entries = new Map<string,LibraryEntry>(media.map(item=>[item.id,{id:item.id,item,name:item.name}]))
  for(const range of library.ranges) {
    const item=entries.get(range.mediaId)?.item
    if(item) entries.set(range.id,{id:range.id,item,range,name:range.name})
  }
  return entries
}

export function pruneLibrary(library:MediaLibrary, gone:Set<string>):MediaLibrary {
  const ranges = library.ranges.filter(r=>!gone.has(r.mediaId) && !gone.has(r.id))
  const removed = new Set([...gone,...library.ranges.filter(r=>gone.has(r.mediaId)).map(r=>r.id)])
  return { ranges, bins:library.bins.map(b=>({...b,ids:b.ids.filter(id=>!removed.has(id))})),
    favorites:library.favorites.filter(id=>!removed.has(id)) }
}

export function normalizeLibrary(lib?:MediaLibrary):MediaLibrary|undefined {
  if(!lib)return
  const ids=(a:unknown)=>Array.isArray(a)?Array.from(new Set(a.filter((x):x is string=>typeof x==='string'))):[]
  const ranges = (Array.isArray(lib.ranges)?lib.ranges:[]).filter(r=>r && typeof r.id==='string' && typeof r.mediaId==='string' &&
    typeof r.name==='string' && Number.isFinite(r.in) && Number.isFinite(r.out) && r.in>=0 && r.out>r.in)
  const bins = (Array.isArray(lib.bins)?lib.bins:[]).filter(b=>b&&typeof b.name==='string'&&typeof b.id==='string')
    .map(b=>({...b,ids:ids(b.ids)}))
  return { ranges,bins,favorites:ids(lib.favorites) }
}

/** Второй формат — совместимость с одиночным перетаскиванием в старых WebKit. */
export function draggedMedia(dt:Pick<DataTransfer,'getData'>) {
  const text=dt.getData('text/plain')
  const payload=dt.getData('application/x-jc-media') || (text.startsWith('jc-media:')?text.slice(9):'')
  if(!payload)return []
  if(!payload.startsWith('['))return [payload]
  try{
    const parsed:unknown=JSON.parse(payload)
    return Array.isArray(parsed)?Array.from(new Set(parsed.filter((id):id is string=>typeof id==='string'))):[]
  }catch{return []}
}
