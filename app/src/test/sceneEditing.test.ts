import { beforeEach,describe,expect,it } from 'vitest'
import * as E from '@/store/editor'
import type { Doc, MediaItem, Nest } from '@/store/types'
import { flatDoc, mapNested } from '@/lib/flatten'
import { localForSource,srcTime } from '@/lib/clipTime'
import { scenePoints,applyScenes,closeGapWithFade } from '@/lib/scenes'
import { libraryEntries,draggedMedia } from '@/lib/library'

const state=E.useEditor.getState,set=E.useEditor.setState
const video:MediaItem={id:'a',kind:'video',name:'A.mov',path:'/A.mov',url:'file:///A.mov',hasAudio:true,hasVideo:true,width:640,height:360,duration:12.014,size:24,mime:'video/mp4',status:'ready',thumbs:[],peaks:null,peaksRate:240}
beforeEach(()=>{
  E.newProject({fps:30})
  set({media:[video],autoRipple:false,ignoreGrouping:false,quantizeFrames:true})
  E.placeMedia(video.id,0)
})
describe('библиотека фрагментов',()=>{
  it('папки, избранное и фрагменты переживают сохранение и загрузку',()=>{
    set({trimmer:{mediaId:'a',in:.2,out:2.6}})
    const r=E.saveSubclip('План')!
    E.editLibrary('Папка',l=>({...l,bins:[{id:'b',name:'Первый',ids:[r.id]}],favorites:['a']}))
    const project=JSON.parse(JSON.stringify(E.serialize()))
    E.load(project)
    const lib=state().doc.library!
    expect(lib).toEqual(project.doc.library)
    expect(libraryEntries(state().media,lib).get(r.id)?.range).toEqual(r)
  })
  it('нет наложения на стыках дробных длительностей, одна пара дорожек и один шаг отмены',()=>{
    const doc=state().doc
    E.placeSequence(['a','a','a'],2,'new:bottom')
    expect(state().doc.tracks.length).toBe(doc.tracks.length+2)
    const audio=state().doc.events.slice(2).filter(e=>e.kind==='audio')
    expect(audio).toHaveLength(3)
    expect(audio[1].start).toBe(audio[0].start+audio[0].length)
    expect(audio[2].start).toBe(audio[1].start+audio[1].length)
    E.undo()
    expect(state().doc).toBe(doc)
  })
  it('удаление исходника после разворачивания сцены не оставляет битых ссылок',()=>{
    const id=E.nestSelected()!
    E.expandNest(id)
    E.deleteSelection()
    E.removeProjectMedia(['a'])
    expect(()=>E.load(E.serialize())).not.toThrow()
  })
  it('передача группы через text/plain и старого одиночного клипа',()=>{
    const data=(v:string)=>({getData:(type:string)=>type==='text/plain'?v:''})
    expect(draggedMedia(data('jc-media:["a","b","a"]'))).toEqual(['a','b'])
    expect(draggedMedia(data('jc-media:a'))).toEqual(['a'])
    expect(draggedMedia(data('jc-media:[bad'))).toEqual([])
  })
  it('рендер сохраняет оригиналы и не запускает вторую звуковую дорожку',()=>{
    const d=state().doc
    E.addRenderedTrack('a',.5,2)
    expect(state().doc.tracks.at(-1)).toMatchObject({kind:'audio',mute:true})
    expect(state().doc.events.slice(2).every(e=>e.start===.5 && e.length===2)).toBe(true)
    E.undo()
    expect(state().doc).toBe(d)
  })
})
describe('сцены и переходы',()=>{
  it('разрезы сохраняют группы и длительность, отменяются вместе',()=>{
    const doc=state().doc
    const e=doc.events[0]
    const points=scenePoints(e,[0,3,6,6,9,12.01])
    expect(points).toEqual([3,6,9])
    applyScenes(e,points,'split')
    const clips=state().doc.events
    expect(clips).toHaveLength(8)
    for(let i=0;i<4;i++){
      expect(clips[i].groupId).toBe(clips[i+4].groupId)
      expect(clips[i].offset).toBe(i*3)
    }
    E.undo()
    expect(state().doc).toBe(doc)
  })
  it('удаление выделения с пятикадровым наплывом',()=>{
    E.setTimeSel(2,4)
    expect(closeGapWithFade()).toBe(true)
    const clips=state().doc.events
    expect(clips).toHaveLength(4)
    expect(clips[1].start).toBeCloseTo(2-5/30)
    expect(clips[1].offset).toBe(4)
    expect(clips[1].start).toEqual(clips[3].start)
  })
  it('детектор учитывает реверс и изменение темпа',()=>{
    const e={...state().doc.events[0],length:5,reverse:true,offset:2,rate:2}
    expect(scenePoints(e,[3,6,9])).toEqual([1.5,3,4.5])
  })
})
describe('отображение времени вложенных сцен',()=>{
  for(const a of [false,true])for(const b of [false,true]){
    it('внешний реверс '+a+', внутренний '+b+' с двумя кривыми скорости',()=>{
      const tr=state().doc.tracks[0]
      const e=state().doc.events[0]
      const outer={...e,start:8,offset:.3,length:5.2,reverse:a,rate:1.13,speedEnv:[{t:0,v:.65},{t:2,v:1.5},{t:5.2,v:.8}]}
      const inner={...e,start:.6,length:4,offset:.7,reverse:b,rate:.73,speedEnv:[{t:0,v:1.8},{t:2.7,v:.65},{t:4,v:1}]}
      const mapped=mapNested(outer,tr,{tracks:[tr],events:[inner]}).events[0]
      for(let i=0;i<=200;i++){
        const u=mapped.length*i/200
        const local=mapped.start+u-outer.start
        const nested=srcTime(outer,local)
        expect(localForSource(outer,nested)).toBeCloseTo(local,7)
        expect(Math.abs(srcTime(mapped,u)-srcTime(inner,nested-inner.start))).toBeLessThan(.0001)
      }
    })
  }
  it('девять и более уровней сохраняют изображение',()=>{
    for(let i=0;i<11;i++)E.nestSelected('Уровень '+i)
    const file=JSON.parse(JSON.stringify(E.serialize()))
    E.load(file)
    expect(flatDoc(state().doc).events.map(e=>e.kind).sort()).toEqual(['audio','video'])
  })
  it('цикл и дубли идентификаторов отклоняются до смены проекта',()=>{
    const d=state().doc
    const e={...d.events[0],nestId:'loop'}
    const loop:Nest={id:'loop',name:'Петля',events:[e],tracks:d.tracks}
    const file=E.serialize()
    const before=state()
    const test=(doc:Doc)=>E.load({...file,doc})
    expect(()=>test({...d,events:[e],nests:{loop}})).toThrow('Циклическая')
    expect(()=>test({...d,events:[e,e]})).toThrow('Повторяется')
    expect(()=>test({...d,tracks:[...d.tracks,d.tracks[0]]})).toThrow('Повторяется')
    expect(state()).toBe(before)
  })
})
