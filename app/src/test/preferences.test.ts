import {describe,it,expect,vi,afterEach} from 'vitest'
import {invoke} from '@tauri-apps/api/core'
import {readWorkspaces,layoutPreset} from '@/lib/workspace'
import {shortcutFile,parseShortcutFile} from '@/lib/shortcutFile'
import {flushSettings,setSetting} from '@/lib/settings'
import {buildShortcuts} from '@/lib/hotkeys'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn()}))
const io=vi.mocked(invoke)
afterEach(()=>{vi.unstubAllGlobals();io.mockReset()})

describe('Перенос настроек монтажа',()=>{
  it('сохраняет удалённую клавишу и изменения без внешних настроек',()=>{
    const draft={'ev.split':['F16'],'win.details':[]}
    const file=shortcutFile(draft)
    expect(parseShortcutFile('\uFEFF'+file)).toEqual(draft)
    expect(buildShortcuts(parseShortcutFile(file)).index.get('F16')?.id).toBe('ev.split')
    expect(file).not.toContain('updateUrl')
  })
  it('не применяет файл с конфликтами, повреждениями или незнакомыми командами',()=>{
    for(const keys of [{'ev.split':['KeyM']},{'ev.split':['mod+KeyQ']},{'ev.split':['F1']},
      {'ev.split':['KeyS','KeyS']},{newCmd:[]},{'ev.split':1},{'ev.split':[null]}]){
      expect(()=>parseShortcutFile(JSON.stringify({version:1,format:'JurasCodec.Shortcuts',keys}))).toThrow()
    }
    for(const file of ['','{}','1','null','[]',' '.repeat(262145)])expect(()=>parseShortcutFile(file)).toThrow()
  })
  it('проверяет обе оси, сохраняет номера и ограничивает набор вкладок',()=>{
    const a={...layoutPreset('timeline',1440),name:'Титры',slot:8,tab:'details'}
    const b={...layoutPreset('mix',1024),name:'Голос',slot:3,tab:'invalid'}
    expect(readWorkspaces([a,b,a,{...a,slot:2,horizontal:{}},{...a,slot:42},null])).toEqual([{...b,tab:'media'},a])
    expect(readWorkspaces({})).toEqual([])
  })
  it('выход дожидается даже изменений, появившихся во время записи',async()=>{
    vi.stubGlobal('window',{setTimeout})
    let finish!:()=>void
    io.mockImplementationOnce(()=>new Promise<void>(r=>{finish=r})).mockResolvedValue(undefined)
    setSetting('shortcuts',{'ev.split':['F16']})
    const first=flushSettings()
    setSetting('shortcuts',{'ev.split':['F17']})
    const second=flushSettings()
    expect(io).toHaveBeenCalledTimes(1)
    finish()
    await Promise.all([first,second])
    expect(io).toHaveBeenCalledTimes(2)
    expect(JSON.parse((io.mock.calls[1][1] as {text:string}).text).shortcuts).toEqual({'ev.split':['F17']})
    await flushSettings()
    expect(io).toHaveBeenCalledTimes(2)
  })
  it('не теряет данные после отказа записи',async()=>{
    vi.stubGlobal('window',{setTimeout})
    io.mockRejectedValueOnce(new Error('нет места')).mockResolvedValue(undefined)
    setSetting('workspaces',[])
    await expect(flushSettings()).rejects.toThrow('нет места')
    await flushSettings()
    expect(io).toHaveBeenCalledTimes(2)
  })
})
