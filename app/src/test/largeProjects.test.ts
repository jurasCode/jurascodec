import {describe,it,expect} from 'vitest'
import {makeEvent,makeTrack,mediaById,newProject,useEditor} from '@/store/editor'
import {eventsIn,frameInstant} from '@/lib/trackEvents'
import {audioBatches} from '@/engine/audioBatch'
import type {MediaItem} from '@/store/types'

describe('Длинный монтаж',()=>{
  it('на каждом из 270 000 кадров трёх часов виден ровно один из 2500 последовательных клипов',()=>{
    const track=makeTrack('video',0)
    const events=Array.from({length:2500},(_,i)=>makeEvent({
      kind:'video',trackId:track.id,start:i*4.32,length:4.32,
    }))
    let mismatches=0
    for(let i=0;i<270000;i++){
      const matches=eventsIn(events,frameInstant(i/25))
      if(matches.length!==1||matches[0]!==events[Math.floor(i/108)])mismatches++
    }
    expect(mismatches).toBe(0)
    expect(eventsIn(events,frameInstant(10800))).toEqual([])
  })
  it('находит фон, короткие перекрытия и события за курсором без изменения порядка стыков',()=>{
    const events=Array.from({length:5000},(_,i)=>makeEvent({
      kind:'video',trackId:'video',start:(i*17)%331,length:i%475===0?500:i%23/11+.01,
    }))
    const sorted=events.slice().sort((a,b)=>a.start-b.start)
    for(let i=0;i<250;i++){
      const a=i*1.7,b=a+i%4
      const found=eventsIn(events,a,b)
      const ref=sorted.filter(e=>e.start<=b&&e.start+e.length>a)
      expect(found.map(e=>e.id)).toEqual(ref.map(e=>e.id))
    }
    const moved=events.map(e=>({...e,start:e.start+600}))
    expect(eventsIn(moved,45)).toEqual([])
    expect(eventsIn(events,45).length).toBeGreaterThan(0)
  })
  it('обновляет индекс после замены одного из 5000 исходников',()=>{
    newProject()
    const media=Array.from({length:5000},(_,i)=>({id:String(i),name:'take'+i} as MediaItem))
    useEditor.setState({media})
    expect(mediaById('4999')).toBe(media[4999])
    useEditor.setState({media:media.map(m=>m.id==='4999'?{...m,name:'новая версия'}:m)})
    expect(mediaById('4999')?.name).toBe('новая версия')
    newProject()
    expect(mediaById('4999')).toBeUndefined()
  })
  it('переиспользует совпавшие участки звука без потери назначений и ограничивает пакеты PCM',()=>{
    const items=Array.from({length:80},(_,i)=>({id:'c'+i,from:0,dur:30,rate:48000,path:String(i%40)}))
    const result=[...audioBatches(items)]
    expect(result.length).toBe(10)
    expect(result[0][0].ids).toEqual(['c0','c40'])
    expect(result.flatMap(r=>r.flatMap(x=>x.ids)).sort()).toEqual(items.map(i=>i.id).sort())
    expect([...audioBatches([{...items[0],dur:600},items[1]])].length).toBe(2)
  })
})
