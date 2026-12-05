import { ChevronLeft, ChevronRight, Diamond, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { FX_LIST, FX_PARAMS, FX_RANGE, fxLabel, fxParam } from '@/lib/dnd'
import { addFx, beginGesture, endGesture, liveUpdate, setCursor, updateEvents, useEditor } from '@/store/editor'
import { addFxKey, fxAt, removeFxKey, setFxValue } from '@/lib/fxkeys'
import type { Fx, TLEvent } from '@/store/types'
import { toast } from 'sonner'
import { CurveEditor } from '@/components/CurveEditor'
import { ColorWheel } from '@/components/ColorWheel'
import { ensureLut, lutState, relinkLutsFromFolder } from '@/lib/curves'
import { cn } from '@/lib/utils'

/** Цепочка эффектов одного события: параметры, удаление. */
export function FxChain({ e }: { e: TLEvent }) {
  const cursor = useEditor((s) => s.cursor)
  const fps = useEditor((s) => s.project.fps)
  if (!e.fx.length) return <p className="p-2 text-[11px] text-muted-foreground">Эффектов нет.</p>
  // время курсора внутри события: значения эффектов показываются и меняются в этот момент
  const local = Math.max(0, Math.min(e.length, cursor - e.start))
  const eps = 0.5 / fps
  const liveFx = (fid: string, patch: { amount?: number; params?: Record<string, number | string> }) =>
    liveUpdate((d) => ({
      ...d,
      events: d.events.map((x) => (x.id === e.id ? { ...x, fx: x.fx.map((y) => (y.id === fid ? setFxValue(y, local, patch, eps) : y)) } : x)),
    }))
  return (
    <>
      {e.fx.map((f0) => {
        const f = fxAt(f0, local)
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
              onValueChange={([v]) => liveFx(f.id, { amount: v })}
              onValueCommit={() => endGesture('Параметр эффекта')}
            />
            {FX_PARAMS[f.type] && <FxParams e={e} f={f} f0={f0} local={local} eps={eps} />}
            {f.type === 'grade' && (
              <button
                className="mt-1 w-full rounded border px-2 py-1 text-[11px] hover:bg-accent"
                onClick={() => {
                  useEditor.setState({ selectedIds: [e.id] })
                  void import('@/components/ColorPage').then((m) => m.useColorPage.setState({ open: true }))
                }}
              >
                Открыть окно цветокоррекции (⌥G)
              </button>
            )}
            <FxKeyBar e={e} f={f0} local={local} eps={eps} />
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
              <DropdownMenuItem key={f.type} onSelect={() => {
                  addFx([e.id], f.type)
                  if (f.type === 'grade') {
                    useEditor.setState({ selectedIds: [e.id] })
                    void import('@/components/ColorPage').then((m) => m.useColorPage.setState({ open: true }))
                  }
                }}>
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
function FxParams({ e, f, f0, local, eps }: { e: TLEvent; f: Fx; f0: Fx; local: number; eps: number }) {
  void f0
  const setParam = (k: string, v: number | string, label: string) =>
    updateEvents([e.id], (x) => ({ ...x, fx: x.fx.map((y) => (y.id === f.id ? setFxValue(y, local, { params: { [k]: v } }, eps) : y)) }), label)
  const live = (k: string, v: number | string) =>
    liveUpdate((d) => ({
      ...d,
      events: d.events.map((x) =>
        x.id === e.id ? { ...x, fx: x.fx.map((y) => (y.id === f.id ? setFxValue(y, local, { params: { [k]: v } }, eps) : y)) } : x,
      ),
    }))
  return (
    <div className={cn('pt-1', f.type === 'wheels' ? 'flex justify-between' : 'space-y-1.5')}>
      {FX_PARAMS[f.type]!.map((p) =>
        p.kind === 'wheel' ? (
          <ColorWheel
            key={p.k}
            label={p.label}
            x={Number(fxParam(f, p.k + 'X'))}
            y={Number(fxParam(f, p.k + 'Y'))}
            l={Number(fxParam(f, p.k + 'L'))}
            onBegin={beginGesture}
            onLive={(v) => {
              const params: Record<string, number> = {}
              if (v.x !== undefined) params[p.k + 'X'] = v.x
              if (v.y !== undefined) params[p.k + 'Y'] = v.y
              if (v.l !== undefined) params[p.k + 'L'] = v.l
              liveUpdate((d) => ({
                ...d,
                events: d.events.map((x) => (x.id === e.id ? { ...x, fx: x.fx.map((y) => (y.id === f.id ? setFxValue(y, local, { params }, eps) : y)) } : x)),
              }))
            }}
            onCommit={(label, v) => {
              if (v) updateEvents([e.id], (x) => ({ ...x, fx: x.fx.map((y) => (y.id === f.id ? setFxValue(y, local, { params: { [p.k + 'X']: v.x, [p.k + 'Y']: v.y, [p.k + 'L']: v.l } }, eps) : y)) }), label)
              else endGesture(label)
            }}
          />
        ) : p.kind === 'curves' ? (
          <CurveEditor
            key={p.k}
            value={String(fxParam(f, p.k))}
            onBegin={beginGesture}
            onLive={(v) => live(p.k, v)}
            onCommit={(v, label) => {
              if (useEditor.getState().gestureStart) {
                live(p.k, v)
                endGesture(label)
              } else setParam(p.k, v, label)
            }}
          />
        ) : p.kind === 'file' ? (
          <div key={p.k} className="flex items-center gap-2 text-[10px]">
            <span
              className={cn('min-w-0 flex-1 truncate', lutState(String(fxParam(f, p.k))) === 'error' ? 'text-destructive' : 'text-muted-foreground')}
              title={String(fxParam(f, p.k))}
            >
              {lutState(String(fxParam(f, p.k))) === 'error' ? 'Файл не найден: ' : ''}
              {String(fxParam(f, p.k)).split('/').pop() || 'Файл не выбран'}
            </span>
            {lutState(String(fxParam(f, p.k))) === 'error' && (
              <button
                className="shrink-0 rounded border border-destructive/60 px-1.5 py-0.5 text-destructive hover:bg-accent"
                title="Найти пропавшие LUT проекта в папке по имени файла"
                onClick={async () => {
                  const r = await relinkLutsFromFolder()
                  if (!r) return
                  if (r.found) toast.success(`Переподключено LUT: ${r.found}${r.missing ? `, не найдено: ${r.missing}` : ''}`)
                  else toast.error('В этой папке нужных файлов .cube нет')
                }}
              >
                Найти в папке…
              </button>
            )}
            <button
              className="shrink-0 rounded border px-1.5 py-0.5 hover:bg-accent"
              onClick={async () => {
                const { open } = await import('@tauri-apps/plugin-dialog')
                const path = await open({ filters: [{ name: 'LUT (.cube)', extensions: ['cube'] }] })
                if (typeof path !== 'string') return
                const l = await ensureLut(path)
                if (!l) return toast.error('Файл .cube не читается или это не 3D LUT')
                setParam(p.k, path, 'LUT: файл')
              }}
            >
              Выбрать .cube…
            </button>
          </div>
        ) : p.color ? (
          <label key={p.k} className="flex items-center gap-2 text-[10px]">
            <span className="w-24 shrink-0 text-muted-foreground">{p.label}</span>
            <input
              type="color"
              className="h-5 w-12 cursor-pointer rounded border bg-transparent p-0"
              value={String(fxParam(f, p.k))}
              onChange={(ev) => setParam(p.k, ev.target.value, p.label)}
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

/** Ключевые кадры эффекта: поставить/удалить ключ под курсором, перейти к соседнему, полоса с ключами. */
function FxKeyBar({ e, f, local, eps }: { e: TLEvent; f: Fx; local: number; eps: number }) {
  const keys = f.keys ?? []
  const onKey = keys.some((k) => Math.abs(k.t - local) < eps)
  const upd = (fn: (x: Fx) => Fx, label: string) => updateEvents([e.id], (x) => ({ ...x, fx: x.fx.map((y) => (y.id === f.id ? fn(y) : y)) }), label)
  const jump = (dir: 1 | -1) => {
    const k = dir > 0 ? keys.find((x) => x.t > local + eps) : [...keys].reverse().find((x) => x.t < local - eps)
    if (k) setCursor(e.start + k.t)
  }
  return (
    <div className="flex items-center gap-1 pt-0.5 text-[10px]">
      <button title="Предыдущий ключ" className="text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={!keys.length} onClick={() => jump(-1)}>
        <ChevronLeft className="size-3" />
      </button>
      <button
        title={keys.length ? 'Ключ в позиции курсора' : 'Анимировать: ключи в начале события и под курсором'}
        className={cn(onKey ? 'text-amber-300' : 'text-muted-foreground hover:text-foreground')}
        onClick={() => upd((x) => addFxKey(x, local, eps), 'Ключ эффекта')}
      >
        <Diamond className="size-3" />
      </button>
      <button title="Следующий ключ" className="text-muted-foreground hover:text-foreground disabled:opacity-30" disabled={!keys.length} onClick={() => jump(1)}>
        <ChevronRight className="size-3" />
      </button>
      <div className="relative h-2.5 flex-1 rounded-sm bg-muted">
        {keys.map((k) => (
          <span
            key={k.t}
            className="absolute top-1/2 size-1.5 -translate-1/2 rotate-45 bg-amber-300"
            style={{ left: `${(k.t / Math.max(0.001, e.length)) * 100}%` }}
          />
        ))}
        <span className="absolute inset-y-0 w-px bg-white/70" style={{ left: `${(local / Math.max(0.001, e.length)) * 100}%` }} />
      </div>
      <button
        title="Удалить ключ под курсором"
        className="text-muted-foreground hover:text-foreground disabled:opacity-30"
        disabled={!onKey}
        onClick={() => upd((x) => removeFxKey(x, local, eps), 'Удаление ключа эффекта')}
      >
        <Trash2 className="size-3" />
      </button>
    </div>
  )
}
