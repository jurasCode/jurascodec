import { Plus, Sparkles, X } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { FX_LIST, FX_PARAMS, FX_RANGE, fxLabel, fxParam } from '@/lib/dnd'
import { addFx, beginGesture, endGesture, liveUpdate, updateEvents, useEditor } from '@/store/editor'
import type { Fx, TLEvent } from '@/store/types'

/** Цепочка эффектов одного события: параметры, удаление. */
export function FxChain({ e }: { e: TLEvent }) {
  if (!e.fx.length) return <p className="p-2 text-[11px] text-muted-foreground">Эффектов нет.</p>
  return (
    <>
      {e.fx.map((f) => {
        const [min, max, step] = FX_RANGE[f.type]
        return (
          <div key={f.id} className="space-y-1.5 border-b px-2 py-2">
            <div className="flex items-center text-[11px]">
              <span>{fxLabel(f.type)}</span>
              <span className="mr-1 ml-auto text-muted-foreground tabular">{FX_PARAMS[f.type] ? `сила ${Math.round(f.amount * 100)}%` : f.amount.toFixed(2)}</span>
              <button
                className="text-muted-foreground hover:text-foreground"
                onClick={() => updateEvents([e.id], (x) => ({ ...x, fx: x.fx.filter((y) => y.id !== f.id) }), 'Удаление эффекта')}
              >
                <X className="size-3" />
              </button>
            </div>
            <Slider
              min={min}
              max={max}
              step={step}
              value={[f.amount]}
              onPointerDown={beginGesture}
              onValueChange={([v]) =>
                liveUpdate((d) => ({
                  ...d,
                  events: d.events.map((x) => (x.id === e.id ? { ...x, fx: x.fx.map((y) => (y.id === f.id ? { ...y, amount: v } : y)) } : x)),
                }))
              }
              onValueCommit={() => endGesture('Параметр эффекта')}
            />
            {FX_PARAMS[f.type] && <FxParams e={e} f={f} />}
          </div>
        )
      })}
    </>
  )
}

/** Плавающее окно «Эффекты события» — открывается кнопкой FX на событии таймлайна. */
export function EventFxPanel() {
  const id = useEditor((s) => s.fxTarget)
  const e = useEditor((s) => (id ? s.doc.events.find((x) => x.id === id) : undefined))
  if (!id || !e) return null
  const close = () => useEditor.setState({ fxTarget: null })
  return (
    <div className="fixed top-16 right-3 z-40 flex max-h-[calc(100vh-5rem)] w-[300px] flex-col rounded-lg border bg-popover shadow-2xl">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
        <Sparkles className="size-3.5 text-amber-300" />
        <span className="truncate text-xs font-medium">Эффекты события — {e.name || 'событие'}</span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={close}>
          <X className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <FxChain e={e} />
      </div>
      <div className="flex shrink-0 justify-between border-t p-2">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="xs" variant="ghost">
              <Plus /> Добавить эффект
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {FX_LIST.map((f) => (
              <DropdownMenuItem key={f.type} onSelect={() => addFx([e.id], f.type)}>
                {f.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="xs" variant="secondary" onClick={close}>
          Готово
        </Button>
      </div>
    </div>
  )
}

/** Параметры составного эффекта (цветокоррекция, хромакей). */
function FxParams({ e, f }: { e: TLEvent; f: Fx }) {
  const live = (k: string, v: number | string) =>
    liveUpdate((d) => ({
      ...d,
      events: d.events.map((x) =>
        x.id === e.id ? { ...x, fx: x.fx.map((y) => (y.id === f.id ? { ...y, params: { ...y.params, [k]: v } } : y)) } : x,
      ),
    }))
  return (
    <div className="space-y-1.5 pt-1">
      {FX_PARAMS[f.type]!.map((p) =>
        p.color ? (
          <label key={p.k} className="flex items-center gap-2 text-[10px]">
            <span className="w-24 shrink-0 text-muted-foreground">{p.label}</span>
            <input
              type="color"
              className="h-5 w-12 cursor-pointer rounded border bg-transparent p-0"
              value={String(fxParam(f, p.k))}
              onChange={(ev) => updateEvents([e.id], (x) => ({ ...x, fx: x.fx.map((y) => (y.id === f.id ? { ...y, params: { ...y.params, [p.k]: ev.target.value } } : y)) }), p.label)}
            />
          </label>
        ) : (
          <div key={p.k} className="flex items-center gap-2 text-[10px]">
            <span className="w-24 shrink-0 truncate text-muted-foreground">{p.label}</span>
            <Slider
              min={p.min}
              max={p.max}
              step={p.step}
              value={[Number(fxParam(f, p.k))]}
              onPointerDown={beginGesture}
              onValueChange={([v]) => live(p.k, v)}
              onValueCommit={() => endGesture(p.label)}
              className="flex-1"
            />
            <span className="w-9 shrink-0 text-right tabular">{Number(fxParam(f, p.k)).toFixed(2)}</span>
          </div>
        ),
      )}
    </div>
  )
}
