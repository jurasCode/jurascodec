import { buildShortcuts, commands, formatCombo, validShortcut, type ShortcutOverrides } from './hotkeys'
import { saveBlob } from './saveFile'

const format='JurasCodec.Shortcuts'
const maxBytes=256*1024

/** Проверяем и явные привязки, и конфликты с неизменёнными командами текущей версии. */
export function parseShortcutFile(text:string):ShortcutOverrides {
  if(text.length>maxBytes)throw new Error('Файл клавиш слишком большой')
  let file
  try { file=JSON.parse(text.replace(/^\uFEFF/,'')) }
  catch { throw new Error('Повреждён файл клавиш') }
  if(file?.format!==format||file.version!==1||!file.keys||typeof file.keys!=='object'||Array.isArray(file.keys))
    throw new Error('Ожидается набор клавиш JurasCodec версии 1')
  const ids=new Map(commands.map(c=>[c.id,c]))
  const draft:ShortcutOverrides={}
  for(const [id,list] of Object.entries(file.keys)){
    if(!ids.has(id))throw new Error('Неизвестная команда · '+id.slice(0,64))
    if(!Array.isArray(list)||!list.every(validShortcut)||new Set(list).size!==list.length)
      throw new Error('Недопустимые или повторяющиеся клавиши · '+ids.get(id)!.label)
    draft[id]=list
  }
  const {keys}=buildShortcuts(draft)
  for(const c of commands){
    const missing=(draft[c.id]??c.keys).find(k=>!keys.get(c.id)?.includes(k))
    if(missing)throw new Error('Конфликт клавиш · '+formatCombo(missing)+' · '+c.label)
  }
  return draft
}

export function shortcutFile(keys:ShortcutOverrides) {
  const data=JSON.stringify({format,version:1,keys},null,2)+'\n'
  parseShortcutFile(data)
  return data
}

export async function exportShortcuts(keys:ShortcutOverrides){
  const data=new Blob([shortcutFile(keys)],{type:'application/json'})
  return saveBlob(data,'JurasCodec.jckeys','jckeys')
}

export async function importShortcuts(){
  const {open}=await import('@tauri-apps/plugin-dialog')
  const path=await open({filters:[{name:'Горячие клавиши JurasCodec',extensions:['jckeys']}]})
  if(typeof path!=='string')return
  const {invoke}=await import('@tauri-apps/api/core')
  const [size]=await invoke<(number|null)[]>('stat_paths',{paths:[path]})
  if(!size||size>maxBytes)throw new Error('Выберите непустой файл .jckeys размером до 256 КБ')
  return parseShortcutFile(await invoke<string>('read_text',{path}))
}
