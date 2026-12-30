import {describe,expect,it} from 'vitest'
import {checkRenderInputs} from '@/engine/renderInputs'
import {validateProject} from '@/lib/validateProject'
import {insertAdjustment,load,makeEvent,makeTrack,newProject,serialize,undo,updateEvents,useEditor} from '@/store/editor'

const state=useEditor.getState
function setup(){
  newProject({fps:30})
  const tracks=[makeTrack('video',0,'Титр'),makeTrack('video',1,'Низ')]
  const event=makeEvent({start:0,length:8,trackId:tracks[1].id,kind:'video',gen:{type:'solid',color:'#223344',color2:'#000000',text:''}})
  useEditor.setState(s=>({doc:{...s.doc,tracks,events:[event]},cursor:2,selectedTrackId:tracks[1].id,timeSel:null}))
  return tracks
}
describe('Корректирующий слой',()=>{
  it('помещает слой над выбранной дорожкой и удаляет с ней за одну отмену',()=>{
    const [top,bottom]=setup()
    insertAdjustment()
    const {doc,fxTarget,selectedIds}=state()
    const layer=doc.events[1]
    expect(layer).toMatchObject({adjustment:true,mediaId:null,start:2,length:6})
    expect(doc.tracks.map(t=>t.id)).toEqual([top.id,layer.trackId,bottom.id])
    expect(selectedIds).toEqual([layer.id])
    expect(fxTarget).toBe(layer.id)
    undo()
    expect(state().doc.events).toHaveLength(1)
    expect(state().fxTarget).toBeNull()
    expect(state().doc.tracks).toEqual([top,bottom])
  })
  it('использует выделенный отрезок и не требует файла при экспорте',async()=>{
    setup()
    useEditor.setState({timeSel:{start:3,end:4.5}})
    insertAdjustment()
    expect(state().doc.events[1]).toMatchObject({start:3,length:1.5})
    expect(state().cursor).toBe(3)
    expect(await checkRenderInputs(state().doc,3,4,true,false)).toHaveLength(2)
  })
  it('сохраняет слой, маску и параметры при открытии',()=>{
    setup()
    insertAdjustment()
    const fx=[{type:'invert' as const,id:'inv',amount:1}]
    const panCrop=[{t:0,mask:'ellipse' as const}]
    updateEvents(state().selectedIds,e=>({...e,fx,panCrop}),'FX')
    const project=JSON.parse(JSON.stringify(serialize()))
    validateProject(project)
    load(project)
    expect(state().doc.events[1]).toMatchObject({adjustment:true,fx,panCrop})
  })
  it('отклоняет подмену исходного файла слоем',()=>{
    setup()
    const project=structuredClone(serialize())
    project.doc.events[0].adjustment=true
    expect(()=>validateProject(project)).toThrow('Корректирующий слой')
  })
})
