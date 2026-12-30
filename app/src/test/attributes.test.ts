import {describe,it,expect} from 'vitest'
import {pasteAttributes,transferAttributes,type PasteOptions} from '@/lib/attributes'
import {attachVideoFx,changeVideoFx,copySelection,duplicateTrack,makeEvent,makeTrack,newProject,undo,useEditor} from '@/store/editor'
import {flatDoc} from '@/lib/flatten'
import {fxAt} from '@/lib/fxkeys'

const state=useEditor.getState
const all:PasteOptions={stretch:true,append:false,groups:['effects','motion','fades','level','audio','speed']}
function setup(){
  newProject()
  const v=makeTrack('video',0),a=makeTrack('audio',1)
  const src=makeEvent({kind:'video',trackId:v.id,start:0,length:2,fadeIn:.25,level:.4,panCrop:[{t:0,x:0},{t:2,x:.3}],groupId:'one',fx:[
    {type:'brightness',id:'light',amount:1.2,keys:[{t:1,amount:1.4}]},
  ]})
  const dst=makeEvent({kind:'video',trackId:v.id,start:8,length:6,offset:1,groupId:'two',fx:[{type:'contrast',id:'contrast',amount:2}]})
  const sound=makeEvent({kind:'audio',trackId:a.id,start:0,length:2,groupId:'one',pitch:3,channels:'swap'})
  const out=makeEvent({kind:'audio',trackId:a.id,start:8,length:6,groupId:'two'})
  useEditor.setState(s=>({doc:{...s.doc,tracks:[v,a],events:[src,dst,sound,out]},ignoreGrouping:false,selectedIds:[src.id]}))
  return {src,dst,v,a,sound,out}
}
describe('Вставка атрибутов',()=>{
  it('масштабирует ключи, отделяет копию и не переносит исходник или положение',()=>{
    const {src,dst}=setup()
    const result=transferAttributes(src,dst,all)
    expect(result).toMatchObject({start:8,length:6,offset:1,groupId:'two',id:dst.id,level:.4,fadeIn:.75})
    expect(result.fx[0].keys?.[0].t).toBe(3)
    expect(result.fx[0].id).not.toBe(src.fx[0].id)
    expect(result.panCrop?.[1].t).toBe(6)
    expect(src.panCrop?.[1].t).toBe(2)
  })
  it('добавляет только цепочку FX с исходным временем',()=>{
    const {src,dst,sound}=setup()
    const result=transferAttributes(src,dst,{append:true,stretch:false,groups:['effects']})
    expect(result.fx.map(f=>f.type)).toEqual(['contrast','brightness'])
    expect(result.fx[1].keys?.[0].t).toBe(1)
    expect(result.level).toBe(dst.level)
    expect(transferAttributes(src,sound,all)).toBe(sound)
  })
  it('распределяет параметры по связанной паре и возвращает проект за один шаг',()=>{
    const {dst}=setup()
    copySelection()
    useEditor.setState({selectedIds:[dst.id]})
    const doc=state().doc
    expect(pasteAttributes(all)).toBe(2)
    expect(state().doc.events[3]).toMatchObject({pitch:3,channels:'swap',groupId:'two'})
    undo()
    expect(state().doc).toEqual(doc)
  })
})
describe('Цепочка видеодорожки',()=>{
  it('вычисляет ключи по единой шкале и не дублирует их при повторном раскрытии',()=>{
    const {v}=setup()
    const owner={...v,trackFx:true,length:14,start:0,fx:[]}
    attachVideoFx(owner,'invert')
    changeVideoFx(owner,fx=>[{...fx[0],keys:[{t:0,amount:0},{t:10,amount:1}]}],'Ключи')
    const flat=flatDoc(state().doc)
    expect(flat.events[1].fx.map(f=>f.type)).toEqual(['contrast','invert'])
    expect(fxAt(flat.events[1].fx[1],1).amount).toBeCloseTo(fxAt(state().doc.tracks[0].videoFx![0],9).amount)
    expect(fxAt(flat.events[1].fx[1],1).amount).toBeCloseTo(.972)
    expect(flatDoc(flat).events[1].fx).toHaveLength(2)
    const copy=duplicateTrack(v.id)!
    expect(copy.videoFx![0].id).not.toBe(state().doc.tracks[0].videoFx![0].id)
    undo()
    changeVideoFx(owner,fx=>fx.map(f=>({...f,bypass:true})),'Отключить')
    expect(flatDoc(state().doc).events[1].fx).toHaveLength(1)
    undo()
    expect(flatDoc(state().doc).events[1].fx).toHaveLength(2)
  })
})
