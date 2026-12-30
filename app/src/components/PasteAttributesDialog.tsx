import { useState } from 'react'
import { toast } from 'sonner'
import { Dialog,DialogContent,DialogDescription,DialogFooter,DialogHeader,DialogTitle } from './ui/dialog'
import { Button } from './ui/button'
import { attributeGroups,pasteAttributes,type AttributeGroup } from '@/lib/attributes'
import { useEditor } from '@/store/editor'

export function PasteAttributesDialog(){
  const source=useEditor(s=>s.clipboard?.events)
  const [groups,set]=useState<AttributeGroup[]>(['effects','motion','audio'])
  const [stretch,scale]=useState(true)
  const [append,add]=useState(false)
  const [error,setError]=useState('')
  const close=()=>useEditor.setState({pasteOptionsOpen:false})
  const video=source?.find(e=>e.kind==='video')
  const audio=source?.find(e=>e.kind==='audio')
  const items=(Object.keys(attributeGroups) as AttributeGroup[]).filter(k=>k==='audio'?!!audio:k==='effects'||k==='motion'?!!video:true)
  const apply=()=>{
    try{
      const changed=pasteAttributes({groups,stretch,append})
      close()
      toast.success('Изменено клипов · '+changed)
    }catch(e){setError((e as Error).message)}
  }
  return <Dialog open onOpenChange={v=>!v&&close()}>
    <DialogContent className="max-h-[92vh] overflow-auto sm:max-w-[460px]">
      <DialogHeader>
        <DialogTitle>Вставить атрибуты</DialogTitle>
        <DialogDescription>Для каждого типа дорожки берётся первый скопированный клип. Длительность и положение выделенных клипов сохраняются.</DialogDescription>
      </DialogHeader>
      <div className="rounded-md border bg-background/50 px-3 py-1 text-[12px]">
        {video&&<p className="truncate py-1">Видео · {video.name||'Видеособытие'}</p>}
        {audio&&<p className="truncate py-1">Звук · {audio.name||'Аудиособытие'}</p>}
      </div>
      <div className="space-y-2 text-[13px]">
        {items.map(k=><label key={k} className="flex items-center gap-2">
          <input type="checkbox" className="accent-sky-500" checked={groups.includes(k)} onChange={ev=>set(ev.target.checked?[...groups,k]:groups.filter(g=>g!==k))}/>
          {attributeGroups[k]}
        </label>)}
      </div>
      <div className="space-y-2 border-t pt-3 text-xs text-slate-300">
        <label className="flex items-center gap-2"><input type="checkbox" checked={stretch} onChange={ev=>scale(ev.target.checked)}/>Подогнать время ключей и фейдов под длину клипа</label>
        {video&&groups.includes('effects')&&<label className="flex items-center gap-2"><input type="checkbox" checked={append} onChange={ev=>add(ev.target.checked)}/>Добавить эффекты к существующей цепочке</label>}
      </div>
      {error&&<p role="alert" className="text-xs text-amber-300">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" onClick={close}>Отмена</Button>
        <Button onClick={apply} disabled={!items.some(k=>groups.includes(k))}>Вставить</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
