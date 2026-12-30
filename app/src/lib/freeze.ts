import { toast } from 'sonner'
import { importPaths } from '@/engine/media'
import { writeBlob } from '@/lib/saveFile'
import { timeToFrame } from '@/lib/time'
import { placeMedia, useEditor } from '@/store/editor'

/** Имя файла всегда остаётся внутри каталога стоп-кадров. */
export function stillName(name:string,frame:number) {
  const clean=Array.from(name.replace(/[\\/:\p{Cc}]/gu,'_').replace(/^\.+/,'').trim()).slice(0,40).join('')
  return (clean||'Кадр')+' — кадр '+frame+' ('+crypto.randomUUID().slice(0,8)+').png'
}

/** Полное разрешение проекта, исходный файл и время нажатия кнопки. */
export async function insertFreezeFrame() {
  const s=useEditor.getState()
  const {project,cursor,projectPath}=s
  const verify=()=>{
    const now=useEditor.getState()
    if(now.sessionId!==s.sessionId||now.doc!==s.doc||now.project!==project||now.projectPath!==projectPath)
      throw new Error('Проект изменился. Вставка отменена.')
  }
  try {
    const {invoke}=await import('@tauri-apps/api/core')
    const {renderStill}=await import('@/engine/export')
    const blob=await renderStill(s)
    verify()
    const dir=await invoke<string>('stills_dir',{projectPath})
    const path=dir+'/'+stillName(project.name,timeToFrame(cursor,project.fps))
    verify()
    await writeBlob(path,blob,true)
    verify()
    const [id]=await importPaths([path])
    verify()
    if(!id)throw new Error('Кадр не импортирован')
    placeMedia(id,cursor,'new:top')
    toast.success('Стоп-кадр вставлен',{description:path})
  }catch(e){
    toast.error('Не удалось вставить стоп-кадр',{description:e instanceof Error?e.message:String(e)})
  }
}
