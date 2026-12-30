import { toast } from 'sonner'
import { useMemo, useState } from 'react'
import { Check, LockKeyhole, Plus, RotateCcw, X } from 'lucide-react'
import { getSetting } from '@/lib/settings'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { buildShortcuts, commands, eventToCombo, fixedShortcut, formatCombo, saveShortcuts, validShortcut, type ShortcutOverrides } from '@/lib/hotkeys'
import { FPS_OPTIONS, formatTimecode, parseTimecode } from '@/lib/time'
import { setCursor, useEditor } from '@/store/editor'

export function Dialogs() {
  return (
    <>
      <ShortcutsDialog />
      <ProjectPropsDialog />
      <GotoDialog />
    </>
  )
}

function ShortcutsDialog() {
  const open=useEditor(s=>s.shortcutsOpen)
  return open?<ShortcutEditor/>:null
}

function ShortcutEditor(){
  const [query,setQuery]=useState('')
  const [busy,setBusy]=useState(false)
  const [record,setRecord]=useState<string|null>(null)
  const [error,setError]=useState('')
  const [draft,setDraft]=useState<ShortcutOverrides>(()=>getSetting('shortcuts')??{})
  const {keys,index,multicam}=useMemo(()=>buildShortcuts(draft),[draft])
  const groups=useMemo(()=>{
    const q=query.trim().toLocaleLowerCase()
    const matches=commands.filter(c=>[c.label,c.group,...(keys.get(c.id)??[]).map(formatCombo)].join(' ').toLowerCase().includes(q))
    const result=new Map<string,typeof matches>()
    for(const c of matches)result.set(c.group,[...(result.get(c.group)??[]),c])
    return [...result]
  },[query,keys])
  const stop=()=>{setRecord(null);setError('')}
  const close=()=>useEditor.setState({shortcutsOpen:false})
  const change=(id:string,v:string[])=>{
    setDraft(old=>({...old,[id]:v}))
    stop()
  }
  async function transfer(load:boolean){
    stop()
    setBusy(true)
    try{
      const files=await import('@/lib/shortcutFile')
      if(load){
        const result=await files.importShortcuts()
        if(result){
          setDraft(result)
          toast.info('Клавиши загружены. Нажмите «Применить», чтобы сохранить изменения.')
        }
      } else if(await files.exportShortcuts(draft))toast.success('Набор клавиш сохранён')
    }catch(error){setError(error instanceof Error?error.message:String(error))}
    finally{setBusy(false)}
  }
  function capture(e:React.KeyboardEvent<HTMLButtonElement>,id:string){
    if(e.code==='Tab')return
    e.stopPropagation()
    e.preventDefault()
    if(e.repeat||/^(Shift|Control|Meta|Alt)/.test(e.code))return
    if(e.code==='Escape')return stop()
    const key=eventToCombo(e.nativeEvent)
    const used=index.get(key)??multicam.get(key)
    if(used?.id===id)return stop()
    if(used)return setError(formatCombo(key)+' уже назначено команде «'+used.label+'»')
    if(fixedShortcut(key)||!validShortcut(key))return setError('Сочетание зарезервировано системой')
    change(id,[key,...(keys.get(id)??[])])
  }
  return <Dialog open onOpenChange={v=>!v&&close()}>
    <DialogContent className="flex max-h-[92vh] flex-col gap-3 sm:max-w-[690px]" onEscapeKeyDown={e=>{if(record){e.preventDefault();stop()}}}>
      <DialogHeader>
        <DialogTitle>Горячие клавиши</DialogTitle>
        <DialogDescription>Нажмите «+» у команды и введите сочетание. Значок замка отмечает команды меню macOS.</DialogDescription>
      </DialogHeader>
      <Input placeholder="Поиск команды или клавиши…" value={query} onChange={e=>{stop();setQuery(e.target.value)}} autoFocus/>
      <ScrollArea className="h-[55vh] min-h-0 pr-3">
        {!groups.length&&<p className="py-6 text-center text-xs text-muted-foreground">Команды не найдены</p>}
        {groups.map(([group,rows])=><section key={group} className="mb-3">
          <h3 className="mb-1 rounded bg-muted px-2 py-1 text-[11px] font-semibold tracking-wide text-slate-300">{group}</h3>
          {rows.map(c=>{
            const combos=keys.get(c.id)??[]
            return <div key={c.id} data-shortcut={c.id} className="flex min-h-8 items-center gap-2 border-b border-white/5 px-2 py-1 text-xs">
              <span className="min-w-[30%] leading-snug">{c.label}</span>
              <div className="ml-auto flex flex-wrap justify-end gap-1">
                {combos.map(k=>fixedShortcut(k)?<span key={k} className="flex items-center gap-1" title="Команда меню macOS"><LockKeyhole size={10} className="text-muted-foreground"/><Kbd>{formatCombo(k)}</Kbd></span>
                  :<button key={k} className="group flex items-center rounded bg-muted px-1 hover:bg-red-400/20" title={'Убрать '+formatCombo(k)} onClick={()=>change(c.id,combos.filter(v=>v!==k))}><Kbd>{formatCombo(k)}</Kbd><X className="text-muted-foreground group-hover:text-red-300" size={11}/></button>)}
              </div>
              <button type="button" className="flex h-6 shrink-0 items-center rounded px-1 text-muted-foreground hover:bg-white/10 hover:text-white aria-pressed:bg-sky-400/15 aria-pressed:text-sky-300" aria-label={'Добавить сочетание — '+c.label} aria-pressed={record===c.id}
                onClick={e=>{setError('');setRecord(record===c.id?null:c.id);e.currentTarget.focus()}}
                onKeyDown={e=>record===c.id&&capture(e,c.id)} onBlur={()=>{if(record===c.id)stop()}}>
                {record===c.id?'Нажмите клавиши…':<Plus size={14}/>}
              </button>
            </div>
          })}
        </section>)}
      </ScrollArea>
      {error&&<div role="alert" className="text-xs text-amber-300">{error}</div>}
      <DialogFooter className="flex items-center sm:justify-between">
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void transfer(true)}>Импорт…</Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={()=>void transfer(false)}>Экспорт…</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={()=>{stop();setDraft({})}}><RotateCcw/>По умолчанию</Button>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant="ghost" onClick={close}>Отмена</Button>
          <Button size="sm" disabled={busy} onClick={()=>{saveShortcuts(draft);close()}}><Check/>Применить</Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

const RES_PRESETS = [
  { label: 'HD 1080p (1920×1080)', w: 1920, h: 1080 },
  { label: 'UHD 4K (3840×2160)', w: 3840, h: 2160 },
  { label: 'HD 720p (1280×720)', w: 1280, h: 720 },
  { label: 'Вертикальное 1080×1920', w: 1080, h: 1920 },
  { label: 'Квадрат 1080×1080', w: 1080, h: 1080 },
  { label: 'DCI 4K (4096×2160)', w: 4096, h: 2160 },
]

function ProjectPropsDialog() {
  const open = useEditor((s) => s.propsOpen)
  const project = useEditor((s) => s.project)
  const [draft, setDraft] = useState(project)
  const set = (p: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...p }))

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (v) setDraft(useEditor.getState().project)
        useEditor.setState({ propsOpen: v })
      }}
    >
      <DialogContent className="sm:max-w-md" onOpenAutoFocus={() => setDraft(useEditor.getState().project)}>
        <DialogHeader>
          <DialogTitle>Свойства проекта</DialogTitle>
          <DialogDescription>Формат кадра и частота кадров таймлайна.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[110px_1fr] items-center gap-x-3 gap-y-2 text-xs">
          <span className="text-muted-foreground">Название</span>
          <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          <span className="text-muted-foreground">Шаблон</span>
          <Select
            value={RES_PRESETS.find((p) => p.w === draft.width && p.h === draft.height)?.label ?? ''}
            onValueChange={(v) => {
              const p = RES_PRESETS.find((x) => x.label === v)!
              set({ width: p.w, height: p.h })
            }}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Свой размер" />
            </SelectTrigger>
            <SelectContent>
              {RES_PRESETS.map((p) => (
                <SelectItem key={p.label} value={p.label}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-muted-foreground">Ширина × высота</span>
          <div className="flex items-center gap-2">
            <Input type="number" value={draft.width} onChange={(e) => set({ width: Math.max(16, +e.target.value) })} />
            ×
            <Input type="number" value={draft.height} onChange={(e) => set({ height: Math.max(16, +e.target.value) })} />
          </div>
          <span className="text-muted-foreground">Частота кадров</span>
          <Select value={String(draft.fps)} onValueChange={(v) => set({ fps: +v })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FPS_OPTIONS.map((f) => (
                <SelectItem key={f} value={String(f)}>
                  {f.toFixed(3).replace('.', ',')} {f === 29.97 || f === 59.94 ? '(drop-frame)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-muted-foreground">Частота звука</span>
          <Select value={String(draft.sampleRate)} onValueChange={(v) => set({ sampleRate: +v })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[44100, 48000, 96000].map((r) => (
                <SelectItem key={r} value={String(r)}>
                  {r.toLocaleString('ru')} Гц
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => useEditor.setState({ propsOpen: false })}>
            Отмена
          </Button>
          <Button onClick={() => useEditor.setState({ project: draft, propsOpen: false })}>Применить</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function GotoDialog() {
  const open = useEditor((s) => s.gotoOpen)
  return (
    <Dialog open={open} onOpenChange={(v) => useEditor.setState({ gotoOpen: v })}>
      <DialogContent className="sm:max-w-xs">
        {/* содержимое монтируется при каждом открытии — поле сразу с текущим таймкодом */}
        <GotoForm />
      </DialogContent>
    </Dialog>
  )
}

function GotoForm() {
  const fps = useEditor((s) => s.project.fps)
  const [value, setValue] = useState(() => formatTimecode(useEditor.getState().cursor, fps))
  const submit = () => {
    const t = parseTimecode(value, fps)
    if (t !== null) setCursor(t)
    useEditor.setState({ gotoOpen: false })
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Перейти к</DialogTitle>
        <DialogDescription>Таймкод чч:мм:сс;кк или секунды.</DialogDescription>
      </DialogHeader>
      <Input
        className="font-tc"
        value={value}
        autoFocus
        onFocus={(e) => e.target.select()}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <DialogFooter>
        <Button onClick={submit}>Перейти</Button>
      </DialogFooter>
    </>
  )
}
