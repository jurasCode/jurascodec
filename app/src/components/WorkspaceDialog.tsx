import { useState } from 'react'
import { Plus, Save, Trash2 } from 'lucide-react'
import { Dialog,DialogContent,DialogTitle,DialogDescription,DialogHeader,DialogFooter } from './ui/dialog'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { applyLayout,slots,type SavedWorkspace } from '@/lib/workspace'
import { shortcutOf } from '@/lib/hotkeys'

function MapPreview({layout}:{layout:SavedWorkspace}){
  const h=Math.min(96,Math.max(4,layout.vertical!.top))
  const master=Math.min(90,Math.max(2,layout.horizontal!.master))
  const w=Math.min(96-master,Math.max(3,layout.horizontal!.dock))
  return <svg viewBox="0 0 160 100" className="h-14" aria-hidden="true">
    <rect x={0} y={0} width={w*1.6-2} height={h-2} rx={3} fill="#60768b"/>
    <rect x={w*1.6} width={(100-w-master)*1.6-2} height={h-2} rx={3} fill="#8bcaff"/>
    <rect x={160-master*1.6} width={master*1.6} height={h-2} rx={2} fill="#68b7a3"/>
    <rect y={h} width={160} height={100-h} rx={3} fill="#465568"/>
    {[1,2].map(n=><path key={n} d={'M0 '+(h+n*(100-h)/3)+'H160'} stroke="#212731" strokeWidth={2}/>)}
  </svg>
}

interface Props {initial:number;profiles:SavedWorkspace[];save:(slot:number,name:string)=>void;close:()=>void}
export default function WorkspaceDialog({initial,profiles,save,close}:Props) {
  const item=(n:number)=>profiles.find(p=>p.slot===n)
  const [slot,select]=useState(initial)
  const [name,rename]=useState(item(initial)?.name??'')
  const [deleting,confirm]=useState(false)
  const active=item(slot)
  const load=()=>{close();applyLayout('slot'+slot as `slot${number}`)}
  const submit=()=>{if(name.trim()&&!deleting)save(slot,name.trim())}
  return <Dialog open onOpenChange={v=>!v&&close()}>
    <DialogContent onOpenAutoFocus={e=>{
      const active=(e.currentTarget as HTMLElement).querySelector<HTMLElement>('[aria-pressed=true]')
      if(active){e.preventDefault();active.focus()}
    }} className="max-h-[94vh] overflow-y-auto sm:max-w-[565px]">
      <DialogHeader>
        <DialogTitle>Мои раскладки</DialogTitle>
        <DialogDescription>Сохраните размеры панелей и открытую вкладку. Двойной щелчок загружает раскладку.</DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-3 gap-2">
        {slots.map(n=>{
          const profile=item(n)
          return <button key={n} type="button" aria-pressed={n===slot}
            onClick={()=>{select(n);rename(profile?.name??'');confirm(false)}}
            onDoubleClick={()=>{if(profile){close();applyLayout(`slot${n}`)}}}
            className="grid min-w-0 gap-1 rounded-md border bg-black/10 px-2 py-1.5 hover:bg-white/5 aria-pressed:border-sky-400 aria-pressed:bg-sky-400/10">
            <span className="flex items-center justify-between text-[11px] text-slate-400">{n}<span>{shortcutOf('layout.slot'+n)}</span></span>
            <span className="grid h-14 place-items-center">{profile?<MapPreview layout={profile}/>:<Plus size={17} className="text-slate-500"/>}</span>
            <span className="truncate text-xs">{profile?.name??'Свободно'}</span>
          </button>
        })}
      </div>
      {deleting?<p className="text-sm">Удалить раскладку «{active?.name}»?</p>:<Input aria-label="Название раскладки" placeholder="Название раскладки" maxLength={40} value={name} onChange={e=>rename(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')submit()}}/>}
      <DialogFooter>
        {deleting?<><Button variant="ghost" onClick={()=>confirm(false)}>Отмена</Button><Button variant="destructive" onClick={()=>save(slot,'')}>Удалить</Button></>:<>
        {active&&<Button variant="ghost" className="mr-auto" aria-label="Удалить раскладку" onClick={()=>confirm(true)}><Trash2/></Button>}
        <Button variant="ghost" onClick={close}>Отмена</Button>
        {active&&<Button variant="secondary" onClick={load}>Загрузить</Button>}
        <Button disabled={!name.trim()} onClick={submit}><Save/>{active?'Заменить текущей':'Сохранить'}</Button>
        </>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
