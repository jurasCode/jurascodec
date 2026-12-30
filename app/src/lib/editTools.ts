import type { Doc, TLEvent } from '@/store/types'

export const editTools = [
  { id:'normal',label:'Обычный',help:'Перемещение и обрезка' },
  { id:'select',label:'Выделение',help:'Выделить клипы рамкой' },
  { id:'split',label:'Лезвие',help:'Разрезать клип щелчком' },
  { id:'time',label:'Диапазон',help:'Выделить интервал поверх клипов' },
  { id:'slip',label:'Содержимое',help:'Сместить содержимое внутри клипа' },
  { id:'slide',label:'Сдвиг',help:'Сдвинуть клип с подрезкой соседей' },
  { id:'roll',label:'Стык',help:'Двигать ближайший стык двух клипов' },
  { id:'stretch',label:'Растяжение',help:'Изменить длительность и скорость' },
  { id:'shuffle',label:'Порядок',help:'Переставить клипы на дорожке' },
  { id:'envelope',label:'Огибающая',help:'Рисовать уровень дорожки, с Shift — панораму' },
  { id:'zoom',label:'Масштаб',help:'Приблизить диапазон, с Alt — отдалить' },
  { id:'pan',label:'Рука',help:'Прокрутить таймлайн' },
] as const

export type EditTool = typeof editTools[number]['id']

export function cycleEditTool(current:EditTool, step=1) {
  return editTools[(editTools.findIndex(t=>t.id===current)+editTools.length+step)%editTools.length].id
}

export function marqueeIds(doc:Doc, start:number, end:number, top:number, bottom:number) {
  const tracks = new Set<string>()
  let y=0
  for(const t of doc.tracks){
    if(y < bottom && y+t.height > top) tracks.add(t.id)
    y+=t.height
  }
  return doc.events.filter(e=>tracks.has(e.trackId) && e.start < end && e.start+e.length > start).map(e=>e.id)
}

/** Вынимаем исходный клип и вставляем его перед/после цели, сохраняя зазоры
 * и двигая связанные дорожки ровно на ту же величину. */
export function shuffle(doc:Doc, source:TLEvent, target:TLEvent, linked:boolean) {
  if(source.id===target.id || source.trackId!==target.trackId) return doc
  const forward = target.start > source.start
  const from = Math.min(source.start,target.start), to = Math.max(source.start,target.start)
  const affected = doc.events.filter(e=>e.trackId===source.trackId && e.start>=from && e.start<=to).sort((a,b)=>a.start-b.start)
  if(affected.some((e,i)=>i && affected[i-1].start+affected[i-1].length > e.start+1e-6)) return doc
  const delta = forward ? target.start+target.length-source.length-source.start : target.start-source.start
  const moves = new Map<string,number>(), groups = new Map<string,number>()
  for(const e of affected){
    const shift = e.id===source.id ? delta : forward ? -source.length : source.length
    moves.set(e.id,shift)
    if(linked && e.groupId){
      if(groups.has(e.groupId) && groups.get(e.groupId)!==shift) return doc
      groups.set(e.groupId,shift)
    }
  }
  const events = doc.events.map(e=>{
    const d = moves.get(e.id) ?? (e.groupId && groups.get(e.groupId))
    return d ? { ...e,start:e.start+d } : e
  })
  if(events.some(e=>e.start< -1e-7))return doc
  return {...doc,events}
}
