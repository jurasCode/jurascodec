import { History, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { redo, undo, useEditor } from '@/store/editor'

/** Окно истории действий: список шагов; щелчок по шагу — откат или повтор до него. */
export function HistoryPanel() {
  const open = useEditor((s) => s.historyOpen)
  const past = useEditor((s) => s.past)
  const future = useEditor((s) => s.future)
  if (!open) return null
  const close = () => useEditor.setState({ historyOpen: false })
  // сверху вниз: начало проекта, выполненные шаги, текущее состояние, отменённые шаги (серым)
  const goPast = (i: number) => {
    // оставить выполненными шаги 0..i
    for (let k = past.length - 1; k > i; k--) undo()
  }
  const goFuture = (i: number) => {
    for (let k = 0; k <= i; k++) redo()
  }
  return (
    <div className="fixed top-16 right-3 z-40 flex max-h-[calc(100vh-5rem)] w-[260px] flex-col rounded-lg border bg-popover shadow-2xl">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
        <History className="size-3.5 text-muted-foreground" />
        <span className="text-xs font-medium">История действий</span>
        <span className="ml-1 text-[10px] text-muted-foreground">{past.length}</span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={close}>
          <X className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-1 text-[11px]">
        <button className={cn('block w-full px-3 py-0.5 text-left hover:bg-accent', !past.length && 'font-medium text-primary')} onClick={() => goPast(-1)}>
          Начало
        </button>
        {past.map((h, i) => (
          <button
            key={`p${i}`}
            className={cn('block w-full truncate px-3 py-0.5 text-left hover:bg-accent', i === past.length - 1 && 'font-medium text-primary')}
            onClick={() => goPast(i)}
          >
            {h.label}
          </button>
        ))}
        {future.map((h, i) => (
          <button key={`f${i}`} className="block w-full truncate px-3 py-0.5 text-left text-muted-foreground/60 hover:bg-accent" onClick={() => goFuture(i)}>
            {h.label}
          </button>
        ))}
      </div>
      <p className="shrink-0 border-t px-2 py-1 text-[10px] text-muted-foreground">Щелчок — вернуться к этому шагу. Серым — отменённые.</p>
    </div>
  )
}
