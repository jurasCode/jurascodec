// Окно «Цветокоррекция» (⌥G): большой кадр с «до/после», видеоскопы, колёса Offset/Lift/Gamma/Gain,
// основные регулировки, кривые, входное преобразование log → Rec.709, пресеты с миниатюрами текущего кадра.
// Всё пишется в эффект «grade» выделенного клипа (одна 3D-таблица — превью и рендер совпадают).

import { useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { toast } from 'sonner'
import { ClipboardCopy, ClipboardPaste, Copy, RotateCcw, Save, SplitSquareHorizontal, Trash2, X } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { ColorWheel } from '@/components/ColorWheel'
import { CurveEditor } from '@/components/CurveEditor'
import { draw as drawScope, MODES, type Mode } from '@/components/Scopes'
import { player } from '@/engine/player'
import { applyGradeData, GRADE_DEF, GRADE_INPUTS, GRADE_PRESETS, type GradeInput, type GradeKey, type GradeParams } from '@/lib/grade'
import { lutSample } from '@/lib/curves'
import { setGradeBypass } from '@/lib/pixelfx'
import { setFxValue, fxAt } from '@/lib/fxkeys'
import { getSetting, setSetting } from '@/lib/settings'
import { formatTimecode } from '@/lib/time'
import { cn } from '@/lib/utils'
import { beginGesture, endGesture, liveUpdate, mediaById, setCursor, uid, updateEvents, useEditor } from '@/store/editor'
import type { Fx, TLEvent } from '@/store/types'

export const useColorPage = create<{ open: boolean }>(() => ({ open: false }))
export const toggleColorPage = () => useColorPage.setState((s) => ({ open: !s.open }))

let clipboard: Record<string, number | string> | null = null

const SLIDERS: { k: GradeKey; label: string; min: number; max: number; step: number }[] = [
  { k: 'exposure', label: 'Экспозиция', min: -3, max: 3, step: 0.01 },
  { k: 'temp', label: 'Температура', min: -1, max: 1, step: 0.01 },
  { k: 'tint', label: 'Оттенок (зелёный ↔ пурпур)', min: -1, max: 1, step: 0.01 },
  { k: 'contrast', label: 'Контраст', min: 0.5, max: 2, step: 0.01 },
  { k: 'pivot', label: 'Опорная точка контраста', min: 0.1, max: 0.9, step: 0.005 },
  { k: 'hl', label: 'Света', min: -1, max: 1, step: 0.01 },
  { k: 'sh', label: 'Тени', min: -1, max: 1, step: 0.01 },
  { k: 'sat', label: 'Насыщенность', min: 0, max: 2, step: 0.01 },
  { k: 'vib', label: 'Вибрация (бледные цвета)', min: -1, max: 1, step: 0.01 },
  { k: 'shSat', label: 'Насыщенность теней', min: 0, max: 2, step: 0.01 },
  { k: 'hlSat', label: 'Насыщенность светов', min: 0, max: 2, step: 0.01 },
  { k: 'matte', label: 'Матовость (подъём чёрного)', min: 0, max: 0.3, step: 0.005 },
]

const WHEELS: { k: 'off' | 'lift' | 'gamma' | 'gain'; label: string }[] = [
  { k: 'lift', label: 'Тени (Lift)' },
  { k: 'gamma', label: 'Средние (Gamma)' },
  { k: 'gain', label: 'Света (Gain)' },
  { k: 'off', label: 'Общий сдвиг (Offset)' },
]

/** Клип для покраски: первый выделенный видеоклип, иначе клип под курсором на верхней дорожке. */
function useTarget(): TLEvent | null {
  const doc = useEditor((s) => s.doc)
  const sel = useEditor((s) => s.selectedIds)
  const cursor = useEditor((s) => s.cursor)
  return useMemo(() => {
    const vids = doc.events.filter((e) => e.kind === 'video' && !e.nestId)
    const s = vids.find((e) => sel.includes(e.id))
    if (s) return s
    const order = new Map(doc.tracks.map((t, i) => [t.id, i]))
    return vids.filter((e) => cursor >= e.start && cursor < e.start + e.length).sort((a, b) => (order.get(a.trackId) ?? 0) - (order.get(b.trackId) ?? 0))[0] ?? null
  }, [doc, sel, cursor])
}

export function ColorPage() {
  const open = useColorPage((s) => s.open)
  if (!open) return null
  return <ColorPageInner />
}

function ColorPageInner() {
  const e = useTarget()
  const doc = useEditor((s) => s.doc)
  const cursor = useEditor((s) => s.cursor)
  const project = useEditor((s) => s.project)
  const fps = project.fps
  const grade = e?.fx.find((f) => f.type === 'grade') ?? null
  const local = e ? Math.min(e.length, Math.max(0, cursor - e.start)) : 0
  const cur = grade ? fxAt(grade, local) : null
  const P = (k: GradeKey) => {
    const v = cur?.params?.[k]
    return typeof v === 'number' ? v : GRADE_DEF[k]
  }
  const [split, setSplit] = useState(0) // 0 — без сравнения, иначе доля «до» слева
  const [scope, setScope] = useState<Mode>('waveform')

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') useColorPage.setState({ open: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ------------------------------------------------------------ правка грейда

  const eps = 0.5 / fps
  /** Применить изменение к грейду клипа; клип без грейда получает его. live — без записи в историю. */
  const patch = (p: { params?: Record<string, number | string>; amount?: number; replace?: boolean }, label?: string) => {
    if (!e) return
    const fn = (x0: TLEvent): TLEvent => {
      // лишние экземпляры грейда (добавленные раньше через меню эффектов) убираются — иначе они накладываются
      const first = x0.fx.find((f) => f.type === 'grade')
      const x = first && x0.fx.filter((f) => f.type === 'grade').length > 1 ? { ...x0, fx: x0.fx.filter((f) => f.type !== 'grade' || f === first) } : x0
      const g = x.fx.find((f) => f.type === 'grade')
      if (!g) {
        const nf: Fx = { id: uid(), type: 'grade', amount: p.amount ?? 1, params: { ...p.params } }
        return { ...x, fx: [nf, ...x.fx] }
      }
      return {
        ...x,
        fx: x.fx.map((f) => {
          if (f.id !== g.id) return f
          if (p.replace) return { ...f, keys: undefined, amount: p.amount ?? f.amount, params: { ...p.params } }
          return setFxValue(f, local, { params: p.params, amount: p.amount }, eps)
        }),
      }
    }
    // пресет и сброс — для всех выделенных видеоклипов сразу
    const sel = useEditor.getState().selectedIds
    const ids = p.replace ? doc.events.filter((x) => x.kind === 'video' && (x.id === e.id || sel.includes(x.id))).map((x) => x.id) : [e.id]
    if (label) updateEvents(ids, fn, label)
    else liveUpdate((d) => ({ ...d, events: d.events.map((x) => (x.id === e.id ? fn(x) : x)) }))
  }

  const sliderRow = (s: (typeof SLIDERS)[number]) => (
    <div key={s.k} className="space-y-0.5">
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>{s.label}</span>
        <button
          className="font-tc tabular-nums hover:text-foreground"
          title="Сбросить"
          onClick={() => patch({ params: { [s.k]: GRADE_DEF[s.k] } }, `Цвет: ${s.label} — сброс`)}
        >
          {P(s.k).toFixed(s.step < 0.01 ? 3 : 2)}
        </button>
      </div>
      <Slider
        min={s.min}
        max={s.max}
        step={s.step}
        value={[P(s.k)]}
        onPointerDown={beginGesture}
        onValueChange={([v]) => patch({ params: { [s.k]: v } })}
        onValueCommit={() => endGesture(`Цвет: ${s.label}`)}
      />
    </div>
  )

  // ------------------------------------------------------------ кадр, «до/после», скопы

  const view = useRef<HTMLCanvasElement>(null)
  const scopeRef = useRef<HTMLCanvasElement>(null)
  const thumbSrc = useRef<ImageData | null>(null)
  const [thumbVer, setThumbVer] = useState(0)
  useEffect(() => {
    const c = view.current
    if (!c) return
    const W = 960
    const H = Math.max(1, Math.round((W * project.height) / project.width))
    const after = document.createElement('canvas')
    const before = document.createElement('canvas')
    let raf = 0
    const run = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        player.render(after, { size: { w: W, h: H } })
        c.width = W
        c.height = H
        const g = c.getContext('2d', { willReadFrequently: true })!
        g.drawImage(after, 0, 0)
        if (split > 0) {
          setGradeBypass(true)
          try {
            player.render(before, { size: { w: W, h: H } })
          } finally {
            setGradeBypass(false)
          }
          const x = Math.round(W * split)
          g.drawImage(before, 0, 0, x, H, 0, 0, x, H)
          g.fillStyle = '#fff'
          g.fillRect(x - 1, 0, 2, H)
          g.font = '600 13px system-ui'
          g.fillStyle = 'rgba(0,0,0,.55)'
          g.fillRect(8, 8, 44, 22)
          g.fillRect(W - 66, 8, 58, 22)
          g.fillStyle = '#fff'
          g.fillText('До', 20, 24)
          g.fillText('После', W - 58, 24)
        }
        // скопы — по кадру «после»
        const sw = 256
        const sh = Math.max(1, Math.round((256 * H) / W))
        const sc = document.createElement('canvas')
        sc.width = sw
        sc.height = sh
        const sg = sc.getContext('2d', { willReadFrequently: true })!
        sg.drawImage(after, 0, 0, sw, sh)
        if (scopeRef.current) drawScope(scopeRef.current, scope, sg.getImageData(0, 0, sw, sh).data, sw, sh)
      })
    }
    run()
    const un = useEditor.subscribe((s, p) => {
      if (s.doc !== p.doc || s.cursor !== p.cursor || s.media !== p.media) run()
    })
    const iv = window.setInterval(() => useEditor.getState().playing && run(), 120)
    return () => {
      un()
      cancelAnimationFrame(raf)
      clearInterval(iv)
    }
  }, [project.width, project.height, split, scope])

  // миниатюры пресетов: текущий кадр без грейда клипа
  useEffect(() => {
    const t = window.setTimeout(() => {
      const w = 160
      const h = Math.max(1, Math.round((w * project.height) / project.width))
      const c = document.createElement('canvas')
      setGradeBypass(true)
      try {
        player.render(c, { size: { w, h } })
      } finally {
        setGradeBypass(false)
      }
      thumbSrc.current = c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h)
      setThumbVer((v) => v + 1)
    }, 250)
    return () => clearTimeout(t)
  }, [cursor, e?.id, e?.mediaId, project.width, project.height])

  const input = (cur?.params?.input as GradeInput) || 'rec709'
  const presetParams = (p: GradeParams): Record<string, number | string> => {
    // творческий вид сохраняет входное преобразование клипа; технический задаёт своё
    const out: Record<string, number | string> = { ...(p as Record<string, number | string>) }
    if (!p.input && input !== 'rec709') out.input = input
    return out
  }
  const userPresets = useUserPresets()
  const allPresets = [...GRADE_PRESETS.map((x) => ({ ...x, user: false })), ...userPresets.map((u, i) => ({ id: `u${i}`, label: u.name, group: 'Мои' as const, hint: 'Свой пресет', p: u.p as GradeParams, user: true }))]
  const thumbs = useMemo(() => {
    const src = thumbSrc.current
    const out = new Map<string, string>()
    if (!src) return out
    const c = document.createElement('canvas')
    c.width = src.width
    c.height = src.height
    const g = c.getContext('2d')!
    for (const pr of allPresets) {
      const d = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height)
      applyGradeData(d.data, { params: presetParams(pr.p), amount: 1 }, lutSample)
      g.putImageData(d, 0, 0)
      out.set(pr.id, c.toDataURL('image/jpeg', 0.8))
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbVer, input, userPresets])

  // ------------------------------------------------------------ клипы таймлайна

  const clips = useMemo(
    () =>
      doc.events
        .filter((x) => x.kind === 'video' && !x.nestId)
        .sort((a, b) => a.start - b.start)
        .slice(0, 200),
    [doc.events],
  )
  const pick = (x: TLEvent) => {
    useEditor.setState({ selectedIds: [x.id] })
    setCursor(x.start + Math.min(x.length / 2, 1))
  }

  const name = e ? (e.name || mediaById(e.mediaId)?.name || 'Клип') : ''
  const groups = ['Техника', 'Кино', 'Настроение', 'Ч/Б', 'Соцсети', 'Мои'] as const

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background text-xs">
      {/* шапка */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <span className="text-sm font-semibold">Цветокоррекция</span>
        <span className="truncate text-muted-foreground">{e ? `${name} · ${formatTimecode(cursor, fps)}` : 'Выделите видеоклип на таймлайне'}</span>
        <div className="ml-auto flex items-center gap-1">
          <HeadBtn title="Сравнение «до/после» (половина кадра без цветокоррекции)" active={split > 0} onClick={() => setSplit(split > 0 ? 0 : 0.5)}>
            <SplitSquareHorizontal className="size-3.5" /> До / после
          </HeadBtn>
          <HeadBtn title="Копировать цветокоррекцию клипа" disabled={!grade} onClick={() => ((clipboard = { ...(cur?.params ?? {}) }), toast.success('Цветокоррекция скопирована'))}>
            <Copy className="size-3.5" /> Копировать
          </HeadBtn>
          <HeadBtn
            title="Вставить цветокоррекцию в выделенные клипы"
            disabled={!clipboard || !e}
            onClick={() => {
              const ids = useEditor.getState().selectedIds.length ? useEditor.getState().selectedIds : e ? [e.id] : []
              updateEvents(ids, (x) => (x.kind !== 'video' ? x : withGrade(x, clipboard!)), 'Вставка цветокоррекции')
            }}
          >
            <ClipboardPaste className="size-3.5" /> Вставить
          </HeadBtn>
          <HeadBtn
            title="Та же цветокоррекция для всех клипов из этого файла"
            disabled={!grade || !e?.mediaId}
            onClick={() => {
              const ids = doc.events.filter((x) => x.kind === 'video' && x.mediaId === e!.mediaId).map((x) => x.id)
              updateEvents(ids, (x) => withGrade(x, cur!.params ?? {}, cur!.amount), 'Цветокоррекция на все клипы файла')
              toast.success(`Применено к клипам: ${ids.length}`)
            }}
          >
            <ClipboardCopy className="size-3.5" /> Всем из файла
          </HeadBtn>
          <HeadBtn title="Сбросить цветокоррекцию клипа" disabled={!grade} onClick={() => patch({ params: {}, amount: 1, replace: true }, 'Сброс цветокоррекции')}>
            <RotateCcw className="size-3.5" /> Сброс
          </HeadBtn>
          <HeadBtn
            title="Убрать эффект цветокоррекции с клипа"
            disabled={!grade}
            onClick={() => updateEvents([e!.id], (x) => ({ ...x, fx: x.fx.filter((f) => f.type !== 'grade') }), 'Удаление цветокоррекции')}
          >
            <Trash2 className="size-3.5" />
          </HeadBtn>
          <button className="ml-2 rounded p-1.5 hover:bg-accent" title="Закрыть (Esc)" onClick={() => useColorPage.setState({ open: false })}>
            <X className="size-4" />
          </button>
        </div>
      </div>

      {/* кадр + скопы */}
      <div className="flex min-h-0 flex-1 gap-2 p-2">
        <div className="relative flex min-w-0 flex-1 items-center justify-center rounded-md bg-black">
          <canvas
            ref={view}
            className="max-h-full max-w-full"
            onPointerDown={(ev) => {
              if (!split) return
              const r = (ev.target as HTMLCanvasElement).getBoundingClientRect()
              const move = (m: PointerEvent) => setSplit(Math.min(0.98, Math.max(0.02, (m.clientX - r.left) / r.width)))
              move(ev.nativeEvent)
              const up = () => {
                window.removeEventListener('pointermove', move)
                window.removeEventListener('pointerup', up)
              }
              window.addEventListener('pointermove', move)
              window.addEventListener('pointerup', up)
            }}
          />
        </div>
        <div className="flex w-[340px] shrink-0 flex-col gap-2">
          <div className="flex gap-0.5 rounded-md bg-muted p-0.5">
            {MODES.map((m) => (
              <button key={m.id} className={cn('flex-1 rounded px-1 py-1 text-[10px]', scope === m.id ? 'bg-background shadow-sm' : 'text-muted-foreground')} onClick={() => setScope(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
          <canvas ref={scopeRef} width={320} height={180} className="w-full rounded-md bg-black" />
          {/* клипы */}
          <div className="min-h-0 flex-1 overflow-y-auto rounded-md border">
            {clips.map((x) => (
              <button
                key={x.id}
                className={cn('flex w-full items-center gap-2 border-b px-2 py-1 text-left last:border-0 hover:bg-accent', x.id === e?.id && 'bg-primary/15')}
                onClick={() => pick(x)}
              >
                <span className={cn('size-2 shrink-0 rounded-full', x.fx.some((f) => f.type === 'grade') ? 'bg-emerald-400' : 'bg-muted-foreground/30')} />
                <span className="min-w-0 flex-1 truncate">{x.name || mediaById(x.mediaId)?.name || 'Клип'}</span>
                <span className="font-tc text-[10px] text-muted-foreground">{formatTimecode(x.start, fps)}</span>
              </button>
            ))}
            {!clips.length && <div className="p-3 text-muted-foreground">На таймлайне нет видеоклипов</div>}
          </div>
        </div>
      </div>

      {/* регулировки */}
      <div className={cn('flex h-[300px] shrink-0 gap-3 overflow-x-auto border-t p-3', !e && 'pointer-events-none opacity-40')}>
        {/* пресеты */}
        <div className="w-[300px] shrink-0 overflow-y-auto pr-1">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium">Пресеты</span>
            <button
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
              disabled={!grade}
              title="Сохранить текущую цветокоррекцию как свой пресет"
              onClick={() => saveUserPreset(cur?.params ?? {})}
            >
              <Save className="size-3" /> Сохранить свой
            </button>
          </div>
          {groups.map((g) => {
            const list = allPresets.filter((x) => x.group === g)
            if (!list.length) return null
            return (
              <div key={g} className="mb-2">
                <div className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground">{g}</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {list.map((pr) => (
                    <button
                      key={pr.id}
                      className="group relative overflow-hidden rounded border text-left hover:border-primary"
                      title={pr.hint}
                      onClick={() => patch({ params: presetParams(pr.p), amount: 1, replace: true }, `Пресет «${pr.label}»`)}
                      onContextMenu={(ev) => {
                        if (!pr.user) return
                        ev.preventDefault()
                        removeUserPreset(Number(pr.id.slice(1)))
                      }}
                    >
                      {thumbs.get(pr.id) ? <img src={thumbs.get(pr.id)} className="aspect-video w-full object-cover" /> : <div className="aspect-video w-full bg-muted" />}
                      <div className="truncate px-1 py-0.5 text-[9.5px] leading-tight">{pr.label}</div>
                    </button>
                  ))}
                </div>
              </div>
            )
          })}
        </div>

        {/* колёса */}
        <div className="shrink-0">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium">Цветовые колёса</span>
            <span className="text-[10px] text-muted-foreground">двойной щелчок — сброс</span>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2">
            {WHEELS.map((w) => (
              <ColorWheel
                key={w.k}
                label={w.label}
                x={P(`${w.k}X` as GradeKey)}
                y={P(`${w.k}Y` as GradeKey)}
                l={P(`${w.k}L` as GradeKey)}
                onBegin={beginGesture}
                onLive={(v) => {
                  const params: Record<string, number> = {}
                  if (v.x !== undefined) params[`${w.k}X`] = v.x
                  if (v.y !== undefined) params[`${w.k}Y`] = v.y
                  if (v.l !== undefined) params[`${w.k}L`] = v.l
                  patch({ params })
                }}
                onCommit={(label, v) => {
                  if (v) patch({ params: { [`${w.k}X`]: v.x, [`${w.k}Y`]: v.y, [`${w.k}L`]: v.l } }, label)
                  else endGesture(label)
                }}
              />
            ))}
          </div>
        </div>

        {/* основные */}
        <div className="grid w-[420px] shrink-0 grid-cols-2 content-start gap-x-4 gap-y-1.5">
          <div className="col-span-2 mb-0.5 font-medium">Основные</div>
          {SLIDERS.map(sliderRow)}
          <div className="col-span-2 space-y-0.5 pt-1">
            <div className="flex justify-between text-[10px] text-muted-foreground">
              <span>Сила цветокоррекции</span>
              <span className="font-tc">{Math.round((cur?.amount ?? 1) * 100)}%</span>
            </div>
            <Slider
              min={0}
              max={1}
              step={0.01}
              value={[cur?.amount ?? 1]}
              onPointerDown={beginGesture}
              onValueChange={([v]) => patch({ amount: v })}
              onValueCommit={() => endGesture('Цвет: сила')}
            />
          </div>
        </div>

        {/* кривые и вход */}
        <div className="w-[230px] shrink-0 space-y-2">
          <div className="font-medium">Исходник</div>
          <select
            className="h-7 w-full rounded border bg-background px-1 text-xs"
            value={input}
            onChange={(ev) => patch({ params: { input: ev.target.value } }, 'Цвет: исходник')}
            title="Если снимали в log-профиле, выберите его — картинка будет переведена в обычный Rec.709"
          >
            {GRADE_INPUTS.map((x) => (
              <option key={x.id} value={x.id}>
                {x.label}
              </option>
            ))}
          </select>
          <div className="font-medium">Кривые</div>
          <CurveEditor
            value={String(cur?.params?.pts ?? '')}
            onBegin={beginGesture}
            onLive={(v) => patch({ params: { pts: v } })}
            onCommit={(v, label) => {
              if (useEditor.getState().gestureStart) {
                patch({ params: { pts: v } })
                endGesture(label)
              } else patch({ params: { pts: v } }, label)
            }}
          />
        </div>
      </div>
    </div>
  )
}

function withGrade(x: TLEvent, params: Record<string, number | string>, amount = 1): TLEvent {
  const g = x.fx.find((f) => f.type === 'grade')
  if (g) return { ...x, fx: x.fx.map((f) => (f.id === g.id ? { ...f, keys: undefined, amount, params: { ...params } } : f)) }
  return { ...x, fx: [{ id: uid(), type: 'grade', amount, params: { ...params } }, ...x.fx] }
}

function HeadBtn({ children, title, onClick, disabled, active }: { children: React.ReactNode; title: string; onClick: () => void; disabled?: boolean; active?: boolean }) {
  return (
    <button
      className={cn('flex h-7 items-center gap-1 rounded px-2 text-[11px] hover:bg-accent disabled:pointer-events-none disabled:opacity-40', active && 'bg-primary/20 text-foreground')}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

// ---------------------------------------------------------------- свои пресеты

const useUserPresetStore = create<{ list: { name: string; p: Record<string, number | string> }[] }>(() => ({ list: getSetting('gradePresets') }))
const useUserPresets = () => useUserPresetStore((s) => s.list)
function saveUserPreset(p: Record<string, number | string>) {
  const list = useUserPresetStore.getState().list
  const name = `Мой ${list.length + 1}`
  const next = [...list, { name, p: { ...p } }]
  useUserPresetStore.setState({ list: next })
  setSetting('gradePresets', next)
  toast.success(`Сохранён пресет «${name}»`, { description: 'Удалить — правый щелчок по нему' })
}
function removeUserPreset(i: number) {
  const next = useUserPresetStore.getState().list.filter((_, k) => k !== i)
  useUserPresetStore.setState({ list: next })
  setSetting('gradePresets', next)
}
