import { useShortcutChanges } from '@/lib/hotkeys'
import {
  ArrowUpFromLine, Clapperboard, PanelsTopLeft, SlidersVertical, Palette, Smartphone,
  ClipboardPaste,
  Copy,
  FilePlus2,
  FolderOpen,
  Import,
  Keyboard,
  Magnet,
  Redo2,
  Save,
  Scissors,
  Settings2,
  SquareSplitHorizontal,
  Trash2,
  Undo2,
  WrapText,
} from 'lucide-react'
import { ToolBtn, ToolSep } from '@/components/ToolBtn'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from './ui/dropdown-menu'
import { commandById, shortcutOf } from '@/lib/hotkeys'
import { useEditor } from '@/store/editor'

const modes=[
  {id:'win.media',label:'Монтаж',icon:Clapperboard},
  {id:'win.mixer',label:'Микшер',icon:SlidersVertical},
  {id:'win.color',label:'Цвет',icon:Palette},
  {id:'win.shorts',label:'Shorts',icon:Smartphone},
]
const run = (id: string) => () => commandById(id).run()

export function MainToolbar({profiles}:{profiles:import('@/lib/workspace').SavedWorkspace[]}) {
  useShortcutChanges()
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const hasSel = useEditor((s) => s.selectedIds.length > 0)
  const hasClip = useEditor((s) => !!s.clipboard)
  const snap = useEditor((s) => s.snap)
  const ripple = useEditor((s) => s.autoRipple)
  const name = useEditor((s) => s.project.name)
  const dirty = useEditor(s=>s.dirty)
  const mixer = useEditor(s=>s.dockTab==='mixer')
  const last = useEditor((s) => s.lastAction)

  return (
    <div className="jc-topbar jc-strip flex h-10 shrink-0 items-center gap-0.5 border-b px-2">
      <ToolBtn tip="Новый проект" cmd="project.new" onClick={run('project.new')}>
        <FilePlus2 />
      </ToolBtn>
      <ToolBtn tip="Открыть проект" cmd="project.open" onClick={run('project.open')}>
        <FolderOpen />
      </ToolBtn>
      <ToolBtn tip="Сохранить" cmd="project.save" onClick={run('project.save')}>
        <Save />
      </ToolBtn>
      <ToolBtn tip="Импорт медиа" cmd="project.import" onClick={run('project.import')}>
        <Import />
      </ToolBtn>
      <ToolBtn tip="Свойства проекта" cmd="project.props" onClick={run('project.props')}>
        <Settings2 />
      </ToolBtn>
      <ToolSep />
      <ToolBtn tip="Отменить" cmd="edit.undo" disabled={!canUndo} onClick={run('edit.undo')}>
        <Undo2 />
      </ToolBtn>
      <ToolBtn tip="Повторить" cmd="edit.redo" disabled={!canRedo} onClick={run('edit.redo')}>
        <Redo2 />
      </ToolBtn>
      <ToolSep />
      <ToolBtn tip="Вырезать" cmd="edit.cut" disabled={!hasSel} onClick={run('edit.cut')}>
        <Scissors />
      </ToolBtn>
      <ToolBtn tip="Копировать" cmd="edit.copy" disabled={!hasSel} onClick={run('edit.copy')}>
        <Copy />
      </ToolBtn>
      <ToolBtn tip="Вставить" cmd="edit.paste" disabled={!hasClip} onClick={run('edit.paste')}>
        <ClipboardPaste />
      </ToolBtn>
      <ToolBtn tip="Удалить" cmd="edit.delete" onClick={run('edit.delete')}>
        <Trash2 />
      </ToolBtn>
      <ToolBtn tip="Разрезать" cmd="ev.split" onClick={run('ev.split')}>
        <SquareSplitHorizontal />
      </ToolBtn>
      <ToolSep />
      <ToolBtn tip="Привязка" cmd="tr.snap" active={snap} onClick={run('tr.snap')}>
        <Magnet />
      </ToolBtn>
      <ToolBtn tip="Автосдвиг (Auto Ripple)" cmd="tr.ripple" active={ripple} onClick={run('tr.ripple')}>
        <WrapText />
      </ToolBtn>
      <ToolSep />
      <ToolBtn tip="Горячие клавиши" cmd="help.shortcuts" onClick={run('help.shortcuts')}>
        <Keyboard />
      </ToolBtn>
      <div className="mx-3 flex min-w-0 flex-1 items-center justify-center gap-2 text-[12px]" title={name+(last?' · '+last:'')}>
        {dirty && <span className="size-1.5 shrink-0 rounded-full bg-[#f6bb62]" title="Есть несохранённые изменения"/>}
        <span className="truncate font-medium text-slate-200">{name}</span>
      </div>
      <nav className="jc-modes" aria-label="Рабочие панели">
        {modes.map(({id,icon:Icon,label})=><button key={id} type="button" onClick={run(id)} title={label+'  '+shortcutOf(id)} aria-label={label} aria-pressed={id===(mixer?'win.mixer':'win.media')}><Icon size={14}/><span>{label}</span></button>)}
      </nav>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button type="button" title="Расположение панелей" aria-label="Расположение панелей" className="mx-1 grid size-7 shrink-0 place-items-center rounded text-slate-300 hover:bg-white/10"><PanelsTopLeft size={15}/></button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          {['default','monitor','timeline','mix','save','restore','manage'].map(id=>{
            const cmd=commandById('layout.'+id)
            return <div key={id}>
              {id==='save'&&<DropdownMenuSeparator/>}
              <DropdownMenuItem className="text-xs" onSelect={()=>cmd.run()}>{cmd.label}<span className="ml-auto text-[11px] text-muted-foreground">{shortcutOf(cmd.id)}</span></DropdownMenuItem>
            </div>
          })}
          {!!profiles.length&&<DropdownMenuSeparator/>}
          {profiles.map(item=><DropdownMenuItem key={item.slot} className="text-xs" onSelect={run('layout.slot'+item.slot)}>
            <span className="min-w-0 flex-1 truncate">{item.slot} · {item.name}</span>
            <span className="text-[11px] text-muted-foreground">{shortcutOf('layout.slot'+item.slot)}</span>
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      <button className="jc-export" type="button" title={'Рендер как…  '+shortcutOf('project.render')} onClick={run('project.render')}><ArrowUpFromLine size={14} strokeWidth={2.25}/>Экспорт</button>
    </div>
  )
}
