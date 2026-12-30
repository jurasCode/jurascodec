import { describe,expect,it } from 'vitest'
import { editTools,cycleEditTool,marqueeIds,shuffle } from '@/lib/editTools'
import { rulerTicks } from '@/components/timeline/rulerMath'
import { duplicateTrack,makeEvent,makeTrack,moveTrack,newProject,undo,useEditor } from '@/store/editor'

function project(){
  newProject()
  const tracks = [makeTrack('video',0),makeTrack('audio',1)]
  const events = tracks.flatMap(t=>[0,4,10].map((start,i)=>makeEvent({
    kind:t.kind, trackId:t.id, start, length:[4,6,2][i], groupId:'g'+i,
  })))
  const doc = {...useEditor.getState().doc,tracks,events}
  useEditor.setState({doc})
  return doc
}
describe('инструменты и дорожки',()=>{
  it('D и Shift+D перебирают набор в обоих направлениях',()=>{
    for(const t of editTools)expect(cycleEditTool(cycleEditTool(t.id),-1)).toBe(t.id)
  })
  it('рамка учитывает высоты дорожек, границы касания исключаются',()=>{
    const d=project()
    expect(marqueeIds(d,4,10,5,76)).toEqual([d.events[1].id])
    expect(marqueeIds(d,3.8,10.1,70,80)).toHaveLength(6)
  })
  it('перестановка клипов разной длины переносит звук и обратима',()=>{
    const d=project(), a=d.events[0], b=d.events[2]
    const after=shuffle(d,a,b,true)
    expect(after.events.map(e=>e.start)).toEqual([8,0,6,8,0,6])
    expect(shuffle(after,after.events[0],after.events[1],true)).toEqual(d)
    const single=shuffle(d,b,a,false)
    expect(single.events.map(e=>e.start)).toEqual([2,6,0,0,4,10])
  })
  it('дублирование даёт независимые клипы, перемещение и отмена сохраняют оригиналы',()=>{
    const d=project()
    const tr=duplicateTrack(d.tracks[0].id)!
    const get=useEditor.getState
    expect(get().doc.events).toHaveLength(9)
    expect(new Set(get().doc.events.map(e=>e.id)).size).toBe(9)
    expect(get().doc.events[6].groupId).not.toEqual(d.events[0].groupId)
    moveTrack(tr.id,0)
    expect(get().doc.tracks[0]).toBe(tr)
    undo();undo()
    expect(get().doc).toBe(d)
  })
  it.each([23.976,24,25,29.97,30,50,59.94,60])('нет дробных кадров и дублей тиков при %s кадр/с',(fps)=>{
    for(const p of [.5,6,43,101,154,200,380,867,2400]){
      const ticks=rulerTicks(186874,188076,p,fps)
      expect(ticks.length).toBeGreaterThan(1)
      expect(ticks.every(t=>Math.abs(t.t*fps-Math.round(t.t*fps))<1e-6)).toBe(true)
      expect(ticks.every((t,i)=>!i||t.x>ticks[i-1].x)).toBe(true)
      const labels=ticks.filter(t=>t.major)
      expect(labels.every((t,i)=>!i||t.x-labels[i-1].x>=90)).toBe(true)
    }
  })
})
