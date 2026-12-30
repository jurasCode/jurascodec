import { describe, expect, it } from 'vitest'
import { changeControl, handlePositions, levelAt, levelPosition, nearestThumb, nudgeControl } from '@/lib/eventControls'
import { cutEdges, moveEdges, slideEdges, slipEvents, stretchEvents } from '@/lib/linkedEdit'
import { srcSpan } from '@/lib/clipTime'
import { makeEvent, newProject, serialize, load, useEditor } from '@/store/editor'

const clips = () => ['video','audio'].flatMap(trackId => [0,1,2].map(j =>
  makeEvent({kind:trackId === 'audio' ? 'audio':'video',trackId,offset:2,start:4*j,length:4,groupId:'g'+j})))
const ids = <T extends {id:string}>(events:T[]) => new Set(events.map(e => e.id))
const group = (events:ReturnType<typeof clips>) => ([id]:string[]) => events.filter(e => e.groupId === events.find(x => x.id===id)!.groupId).map(e => e.id)
describe('монтаж связанных клипов', () => {
  it('единая граница стыка по более короткому звуку', () => {
    const list = clips()
    const pair = cutEdges(list,list[0],list[1],group(list))
    const after = moveEdges(list,pair,1.5,1/30,e => e.kind === 'video' ? 12 : 6.25)
    for (const i of [0,3]) {
      expect(after[i].length).toBe(4.25)
      expect(after[i+1]).toMatchObject({start:4.25, offset:2.25,length:3.75})
      expect(after[i+2]).toBe(list[i+2])
    }
  })
  it('сдвиг с соседями сохраняет длительность и синхронность всех стыков', () => {
    const list=clips()
    const range = slideEdges(list,ids([list[1],list[4]]),group(list))
    const after=moveEdges(list,range,-9,1/30,()=>12)
    for (const i of [0,3]) {
      expect(after[i].length).toBe(2)
      expect(after[i+1]).toMatchObject({start:2,length:4,offset:2})
      expect(after[i+2]).toMatchObject({start:6,offset:0,length:6})
    }
  })
  it('slip ограничен обоими источниками и понимает реверс', () => {
    const list=clips()
    list[3].reverse=true
    const after=slipEvents(list,ids([list[0],list[3]]),2,e => e.reverse ? 6.5 : 12)
    expect(after[0].offset).toBe(1.5)
    expect(after[3].offset).toBe(2.5)
  })
  it('растяжение сохраняет длительность исходника с переменной скоростью', () => {
    const list=clips()
    list[0].speedEnv=[{t:0,v:.5},{t:2,v:2},{t:4,v:1}]
    const after=stretchEvents(list,ids([list[0],list[3]]),2,1/30)
    for(const i of [0,3]) {
      expect(after[i].length).toBe(6)
      expect(srcSpan(after[i])).toBeCloseTo(srcSpan(list[i]),10)
    }
    expect(after[0].speedEnv?.[1].t).toBe(3)
  })
})
describe('ручки на таймлайне', () => {
  it('не перекрываются на коротких клипах и при длинном фейде', () => {
    for(const width of [40,50,100,1000]) for(let i=0;i<width;i++){
      const [a,b]=handlePositions(width,i,width-i)
      expect(Math.abs(a-b)).toBeGreaterThanOrEqual(19)
      expect(a).toBeGreaterThanOrEqual(10)
      expect(b).toBeLessThanOrEqual(width-10)
    }
  })
  it('шкалы уровня обратимы, границы громкости и прозрачности разные',()=>{
    for(const level of [0,.001,.1,.4,.9999,1,1.2,2,4,8]) expect(levelAt(levelPosition(level,true),true)).toBeCloseTo(level,10)
    const list=clips()
    expect(changeControl(list[0],'level',20).level).toBe(1)
    expect(changeControl(list[3],'level',20).level).toBe(8)
    expect(nudgeControl(list[0],'fade-in',1,1,30).fadeIn).toBeCloseTo(31/30)
    expect(changeControl(list[0],'fade-in',.8,true)).toMatchObject({fadeIn:0,manualFadeIn:false})
  })
  it('ближайший кадр до, между и после меток',()=>{
    const thumbs=[{t:1},{t:3},{t:5}]
    expect([0,2,2.1,3.8,4.2,55].map(t=>nearestThumb(thumbs,t).t)).toEqual([1,1,3,3,5,5])
  })
  it('проект запоминает отключение кроссфейдов, старый проект получает прежнее значение',()=>{
    newProject()
    useEditor.setState({autoCrossfade:false})
    const file=serialize()
    newProject()
    expect(useEditor.getState().autoCrossfade).toBe(true)
    load(file)
    expect(useEditor.getState().autoCrossfade).toBe(false)
    load({...file,autoCrossfade:undefined})
    expect(useEditor.getState().autoCrossfade).toBe(true)
  })
})
