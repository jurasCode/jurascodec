import {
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
import { commandById } from '@/lib/hotkeys'
import { useEditor } from '@/store/editor'

const run = (id: string) => () => commandById(id).run()

export function MainToolbar() {
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const hasSel = useEditor((s) => s.selectedIds.length > 0)
  const hasClip = useEditor((s) => !!s.clipboard)
  const snap = useEditor((s) => s.snap)
  const ripple = useEditor((s) => s.autoRipple)
  const name = useEditor((s) => s.project.name)
  const last = useEditor((s) => s.lastAction)

  return (
    <div className="flex h-8 shrink-0 items-center gap-0.5 border-b bg-card px-1.5">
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
      <div className="ml-auto flex items-center gap-3 truncate pr-1 text-[11px] text-muted-foreground">
        {last && <span className="truncate">{last}</span>}
        <span className="font-medium text-foreground/80">{name}</span>
      </div>
    </div>
  )
}
