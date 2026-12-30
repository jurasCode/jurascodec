import type { Doc } from '@/store/types'
import { formatTimecode } from './time'

export const editKinds = {video:'Видео', audio:'Звук', text:'Текст', marker:'Маркер', region:'Регион'} as const
export type EditKind = keyof typeof editKinds
export interface EditRow {
  id:string
  kind:EditKind
  label:string
  trackId?:string
  track:string
  color?:string
  start:number
  end?:number
}

export function editRows(doc:Doc):EditRow[] {
  const tracks = new Map(doc.tracks.map((t,i)=>[t.id,{track:(i+1)+' · '+(t.name || editKinds[t.kind]), color:t.color}]))
  const rows:EditRow[] = doc.events.map(e=>({
    id:e.id, ...tracks.get(e.trackId)!, trackId:e.trackId,
    kind:e.gen?.type==='text' ? 'text' : e.kind,
    label:e.gen?.type==='text' ? e.gen.text : e.name,
    start:e.start, end:e.start+e.length,
  }))
  for (const m of doc.markers) rows.push({id:m.id,kind:'marker',track:'',label:m.label,start:m.time,color:m.color || '#ffb556'})
  for (const r of doc.regions) rows.push({id:r.id,kind:'region',track:'',label:r.label,start:r.start,end:r.end,color:r.color || '#53d9b4'})
  return rows.sort((a,b)=>a.start-b.start)
}

/** Обрабатываем только исходные строки. Подстроки в новой надписи не заменяются повторно. */
export function replaceLabels(doc:Doc,rows:EditRow[],find:string,value:string):Doc {
  if (!rows.length) return doc
  const pattern=find && new RegExp(find.replace(/[.*+?^{}$()|[\]\\]/g,'\\$&'),'giu')
  const ids=new Map(rows.map(row=>[row.kind+':'+row.id,row.label]))
  let changed=false
  const replace=(kind:EditKind,id:string,input:string)=>{
    if (ids.get(kind+':'+id)!==input) return input
    const next=pattern ? input.replace(pattern,()=>value) : value
    if(next!==input) changed=true
    return next
  }
  const events=doc.events.map(e=>{
    if(e.gen?.type==='text'){
      const text=replace('text',e.id,e.gen.text)
      if(text===e.gen.text) return e
      const name=e.name===e.gen.text.split('\n')[0].slice(0,40) ? text.split('\n')[0].slice(0,40) : e.name
      return {...e,name,gen:{...e.gen,text}}
    }
    const name=replace(e.kind,e.id,e.name)
    return name===e.name?e:{...e,name}
  })
  const markers=doc.markers.map(m=>{
    const label=replace('marker',m.id,m.label)
    return label===m.label?m:{...m,label}
  })
  const regions=doc.regions.map(r=>{
    const label=replace('region',r.id,r.label)
    return label===r.label?r:{...r,label}
  })
  return changed ? {...doc,events,markers,regions} : doc
}

function csvCell(value:string) {
  const safe=/^[\s\p{Cc}]*[=+@\-＝＋＠－]/u.test(value) ? "'"+value : value
  return '"'+safe.replace(/"/g,'""')+'"'
}

export function editCsv(rows:EditRow[],fps:number) {
  const tc=(v?:number)=>v===undefined?'':formatTimecode(v,fps)
  const headers=['Тип','Дорожка','Название или текст','Начало','Конец','Длительность','Частота кадров']
  return '\uFEFF'+[headers,...rows.map(r=>[editKinds[r.kind],r.track,r.label,tc(r.start),tc(r.end),
    r.end===undefined?'':tc(r.end-r.start),String(fps)])].map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n'
}
