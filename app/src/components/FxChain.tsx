import { ArrowDown, ArrowUp, Power, ChevronLeft, ChevronRight, Diamond, Plus, Sparkles, Trash2, X } from 'lucide-react'
import { FxLane } from './FxLane'
import { HistorySlider } from '@/components/HistorySlider'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Button } from '@/components/ui/button'
import { FX_LIST, FX_PARAMS, FX_RANGE, fxLabel, fxParam } from '@/lib/dnd'
import { attachVideoFx, beginGesture, changeVideoFx, endGesture, projectEnd, setCursor, useEditor, type FxOwner } from '@/store/editor'
import { addFxKey, fxAt, removeFxKey, setFxValue } from '@/lib/fxkeys'
import type { Fx } from '@/store/types'
import { toast } from 'sonner'
import { CurveEditor } from '@/components/CurveEditor'
import { ColorWheel } from '@/components/ColorWheel'
import { ensureLut, lutState, relinkLutsFromFolder } from '@/lib/curves'
import { cn } from '@/lib/utils'

function editFx(e:FxOwner,id:string,edit:(f:Fx)=>Fx,label?:string){
  changeVideoFx(e,list=>list.map(f=>f.id===id?edit(f):f),label)
}
function moveFx(e:FxOwner,index:number,delta:number){
  changeVideoFx(e,list=>{
    const out=list.slice()
    out.splice(index+delta,0,...out.splice(index,1))
    return out
  },'Порядок видеоэффектов')
}
export function FxChain({ e }: { e: FxOwner }) {
  const cursor = useEditor((s) => s.cursor)
  const fps = useEditor((s) => s.project.fps)
  if (!e.fx.length) return <p className="p-2 text-[11px] text-muted-foreground">Эффектов нет.</p>
  // время курсора внутри события: значения эффектов показываются и меняются в этот момент
  const local = Math.max(0, Math.min(e.length, cursor - e.start))
  const eps = 0.5 / fps
  const liveFx = (fid: string, patch: { amount?: number; params?: Record<string, number | string> }) =>
    editFx(e,fid,f=>setFxValue(f,local,patch,eps))
  return (
    <>
      {e.fx.map((f0,index) => {
        const f = fxAt(f0, local)
        const [min, max, step] = FX_RANGE[f.type]
        return (
          <div key={f.id} className="space-y-1.5 border-b px-2 py-2">
            <div className="flex items-center text-[11px]">
              <button title={f.bypass?'Включить эффект':'Временно отключить эффект'} aria-pressed={!f.bypass}
                className="mr-1 rounded p-1 text-slate-500 hover:bg-white/10 aria-pressed:text-sky-300"
                onClick={()=>editFx(e,f.id,x=>({...x,bypass:!x.bypass}),'Переключение эффекта')}><Power size={13}/></button>
              <span className={cn("min-w-0 flex-1 truncate",f.bypass&&"text-muted-foreground line-through")} title={fxLabel(f.type)}>{fxLabel(f.type)}</span>
              {e.fx.length>1&&<>
                <button title="Применить раньше" className="p-1 disabled:opacity-20" disabled={!index} onClick={()=>moveFx(e,index,-1)}><ArrowUp size={12}/></button>
                <button title="Применить позже" className="p-1 disabled:opacity-20" disabled={index===e.fx.length-1} onClick={()=>moveFx(e,index,1)}><ArrowDown size={12}/></button>
              </>}
              <span className="mr-1 ml-auto text-muted-foreground tabular">{FX_PARAMS[f.type] ? `сила ${Math.round(f.amount * 100)}%` : f.amount.toFixed(2)}</span>
              <button
                className="text-muted-foreground hover:text-foreground"
                onClick={() => changeVideoFx(e,list=>list.filter(y=>y.id!==f.id),'Удаление эффекта')}
              >
                <X className="size-3" />
              </button>
            </div>
            <HistorySlider
              min={min}
              max={max}
              step={step}
              value={[f.amount]}
              onValueChange={([v]) => liveFx(f.id, { amount: v })}
              historyLabel={'Параметр эффекта'}
            />
            {FX_PARAMS[f.type] && <FxParams e={e} f={f} f0={f0} local={local} eps={eps} />}
            {!e.trackFx && f.type === 'grade' && (
              <button
                className="mt-1 w-full rounded border px-2 py-1 text-[11px] hover:bg-accent"
                onClick={() => {
                  useEditor.setState({ selectedIds: [e.id] })
                  void import('@/store/colorPage').then((m) => m.useColorPage.setState({ open: true }))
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
  const track=useEditor(s=>id?.startsWith('track:')?s.doc.tracks.find(t=>t.id===id.slice(6)&&t.kind==='video'):null)
  const length=useEditor(s=>track?Math.max(1,projectEnd(),s.cursor):0)
  const clip=useEditor(s=>id?s.doc.events.find(x=>x.id===id):null)
  const e:FxOwner|null|undefined=track?{id:track.id,name:track.name,start:0,length,fx:track.videoFx??[],trackFx:true}:clip
  if (!id || !e) return null
  const close = () => useEditor.setState({ fxTarget: null })
  return (
    <div className="fixed top-16 right-3 z-40 flex max-h-[calc(100vh-5rem)] w-[300px] flex-col rounded-lg border bg-popover shadow-2xl">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
        <Sparkles className="size-3.5 text-amber-300" />
        <span className="truncate text-xs font-medium">{e.trackFx?'Эффекты дорожки':'Эффекты события'} — {e.name || (e.trackFx?'видео':'событие')}</span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={close}>
          <X className="size-3.5" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {e.trackFx&&<p className="border-b px-2 py-1.5 text-[11px] leading-4 text-slate-400">Применяются к каждому клипу после его собственных эффектов. Время ключей отсчитывается от начала проекта.</p>}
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
                  attachVideoFx(e, f.type)
                  if (!e.trackFx && f.type === 'grade') {
                    useEditor.setState({ selectedIds: [e.id] })
                    void import('@/store/colorPage').then((m) => m.useColorPage.setState({ open: true }))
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
function FxParams({ e, f, f0, local, eps }: { e: FxOwner; f: Fx; f0: Fx; local: number; eps: number }) {
  void f0
  const setParam = (k: string, v: number | string, label?: string) =>
    editFx(e,f.id,y=>setFxValue(y,local,{params:{[k]:v}},eps),label)
  const live = (k:string,v:number|string)=>setParam(k,v)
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
              editFx(e,f.id,y=>setFxValue(y,local,{params},eps))
            }}
            onCommit={(label, v) => {
              if (v) editFx(e,f.id,y=>setFxValue(y,local,{params:{[p.k+'X']:v.x,[p.k+'Y']:v.y,[p.k+'L']:v.l}},eps),label)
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
            <HistorySlider
              min={p.min}
              max={p.max}
              step={p.step}
              value={[Number(fxParam(f, p.k))]}
              onValueChange={([v]) => live(p.k, v)}
              historyLabel={p.label}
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
function FxKeyBar({ e, f, local, eps }: { e: FxOwner; f: Fx; local: number; eps: number }) {
  const keys = (f.keys ?? []).filter(k=>k.t>=0&&k.t<=e.length)
  const onKey = keys.some((k) => Math.abs(k.t - local) < eps)
  const upd = (fn: (x: Fx) => Fx, label: string) => editFx(e,f.id,fn,label)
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
      <FxLane key={f.id} e={e} f={f}/>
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
