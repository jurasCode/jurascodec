import {describe,it,expect} from 'vitest'
import {findCommand,buildShortcuts,commands,fixedShortcut,commandById,validShortcut} from '@/lib/hotkeys'
import {newProject,useEditor,makeEvent,undo} from '@/store/editor'

describe('Клавиши',()=>{
  it('нет совпадений, недоступных клавиш и повторяющихся команд',()=>{
    const {index,keys,multicam}=buildShortcuts()
    expect(new Set(commands.map(c=>c.id)).size).toBe(commands.length)
    for(const c of commands)for(const k of c.keys){
      expect(validShortcut(k),k).toBe(true)
      expect((c.multicamOnly?multicam:index).get(k)?.id,k).toBe(c.id)
      expect(keys.get(c.id)).toContain(k)
    }
  })
  it('цифры адресуют маркеры и камеры только в соответствующем режиме',()=>{
    for(const mode of [false,true,false]){
      useEditor.setState({multicamMode:mode})
      for(let i=1;i<=9;i++)expect(findCommand({code:'Digit'+i} as KeyboardEvent)?.id).toBe((mode?'mc.take':'mk.goto')+i)
      expect(findCommand({code:'Digit0'} as KeyboardEvent)?.id).toBe('mk.goto0')
    }
  })
  it('поддерживает сброс, переназначение и удаление, сохраняет команды macOS',()=>{
    const map=buildShortcuts({'ev.split':['KeyB','F1','mod+KeyQ'],'help.shortcuts':[],'project.save':[]})
    expect(map.index.get('KeyB')?.id).toBe('ev.split')
    expect(map.index.has('KeyS')).toBe(false)
    expect(map.index.get('F1')?.id).toBe('help.shortcuts')
    expect(map.index.get('mod+KeyS')?.id).toBe('project.save')
    expect(map.index.has('mod+KeyQ')).toBe(false)
    expect(buildShortcuts().index.get('KeyS')?.id).toBe('ev.split')
    expect(fixedShortcut('mod+KeyW')).toBe(true)
  })
  it('повышает только звук связанной группы и делает один шаг отмены',()=>{
    newProject()
    const {doc}=useEditor.getState()
    const events:typeof doc.events=[]
    for(const t of doc.tracks.filter((t,i,all)=>all.findIndex(x=>x.kind===t.kind)===i))
      events.push(makeEvent({trackId:t.id,kind:t.kind,groupId:'together',start:0,length:1}))
    useEditor.setState({doc:{...doc,events},selectedIds:[events.find(e=>e.kind==='video')!.id],ignoreGrouping:false})
    commandById('audio.pitchUp').run()
    const changed=useEditor.getState().doc.events
    expect(changed.find(e=>e.kind==='audio')?.pitch).toBe(1)
    expect(changed.find(e=>e.kind==='video')?.pitch).toBeUndefined()
    undo()
    expect(useEditor.getState().doc.events).toEqual(events)
  })
})
