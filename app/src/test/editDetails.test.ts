import {describe, expect, it} from 'vitest'
import { editCsv,editRows,replaceLabels } from '@/lib/editDetails'
import { commit, makeEvent, makeTrack, newProject, undo, useEditor } from '@/store/editor'
import type { Doc } from '@/store/types'

function fixture():Doc{
  const tr=makeTrack('video',0,'Автор')
  const clip=makeEvent({id:'c',name:'Дубль [2]',trackId:tr.id,kind:'video',start:2,length:7})
  const title=makeEvent({id:'t',name:'Дубль [2]',trackId:tr.id,kind:'video',start:1,length:3,
    gen:{type:'text',text:'Дубль [2]\nЕщё дубль [2]',x:0,y:0,size:.05,color:'#fff',color2:'#000'}})
  return {tracks:[tr],events:[clip,title],markers:[{id:'t',time:4,label:'Дубль [2]'}],regions:[{id:'m',start:0,end:6,label:'План'}]}
}

describe('Монтажный список',()=>{
  it('сортирует события и метки, сохраняет длительности и все строки титров',()=>{
    const r=editRows(fixture())
    expect(r.map(row=>row.kind)).toEqual(['region','text','video','marker'])
    expect(r[1]).toMatchObject({label:'Дубль [2]\nЕщё дубль [2]',track:'1 · Автор',start:1,end:4})
    expect(r[3].end).toBeUndefined()
  })
  it('заменяет литерал без регулярных выражений и спецподстановок, учитывает фильтр и регистр',()=>{
    const d=fixture()
    const edited=replaceLabels(d,[editRows(d)[1]],'дубль [2]','$&')
    expect(edited.events[1].gen?.text).toBe('$&\nЕщё $&')
    expect(edited.events[1].name).toBe('$&')
    expect(edited.events[0]).toBe(d.events[0])
    expect(edited.markers[0]).toBe(d.markers[0])
    expect(edited.events[1].gen?.color).toBe('#fff')
    expect(replaceLabels(edited,[editRows(d)[1]],'','Чужая правка')).toBe(edited)
    expect(replaceLabels(d,editRows(d),'без совпадений','')).toBe(d)
  })
  it('восстанавливает все дорожки и метки одним действием',()=>{
    newProject()
    const doc=fixture()
    useEditor.setState({doc})
    commit('Замена',d=>replaceLabels(d,editRows(d),'Дубль','Фрагмент'))
    expect(useEditor.getState().doc.markers[0].label).toBe('Фрагмент [2]')
    expect(useEditor.getState().doc.events[1].name).toBe('Фрагмент [2]')
    expect(useEditor.getState().past).toHaveLength(1)
    undo()
    expect(useEditor.getState().doc).toBe(doc)
  })
  it('экранирует управляющие ячейки CSV, переносы, кавычки и drop-frame',()=>{
    const d=fixture()
    d.markers[0]={id:'m1',time:1800/29.97,label:' \t=1+2,"опасно"'}
    const text=editCsv(editRows(d),29.97)
    expect(text).toContain('"Дубль [2]\nЕщё дубль [2]"')
    expect(text).toContain('"\' \t=1+2,""опасно"""')
    expect(text).toContain('00:01:00;02')
  })
})
