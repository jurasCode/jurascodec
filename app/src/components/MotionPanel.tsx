import { useRef } from 'react'
import { ChevronLeft, ChevronRight, Circle, Diamond, Move, RotateCcw, Square, Trash2, X } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { Button } from '@/components/ui/button'
import { ToolBtn } from '@/components/ToolBtn'
import {
  IDENTITY,
  PC_GROUPS,
  groupOf,
  keyHas,
  motionAt,
  moveGroupKey,
  removeGroupKey,
  setGroupKey,
  type PcGroup,
} from '@/lib/automation'
import { formatTimecode } from '@/lib/time'
import { cn } from '@/lib/utils'
import { beginGesture, endGesture, liveUpdate, q, setCursor, setPanCrop, setTrackMotion, useEditor } from '@/store/editor'
import type { Keyframe, MaskShape, Motion } from '@/store/types'

const pct = (v: number) => `${Math.round(v * 100)}%`
type NumKey = 'x' | 'y' | 'scale' | 'rotation' | 'cropL' | 'cropR' | 'cropT' | 'cropB' | 'maskX' | 'maskY' | 'maskW' | 'maskH' | 'maskFeather'
interface Field {
  k: NumKey
  label: string
  min: number
  max: number
  step: number
  fmt: (v: number) => string
}
const F = (k: NumKey, label: string, min: number, max: number, step: number, fmt: (v: number) => string): Field => ({ k, label, min, max, step, fmt })

const SECTIONS: { g: PcGroup; fields: Field[]; eventOnly?: boolean }[] = [
  { g: 'pos', fields: [F('x', 'Позиция X', -1, 1, 0.001, pct), F('y', 'Позиция Y', -1, 1, 0.001, pct)] },
  { g: 'scale', fields: [F('scale', 'Масштаб', 0.05, 4, 0.005, pct)] },
  { g: 'rot', fields: [F('rotation', 'Поворот', -180, 180, 0.5, (v) => `${v.toFixed(1)}°`)] },
  {
    g: 'crop',
    eventOnly: true,
    fields: [
      F('cropL', 'Слева', 0, 0.9, 0.001, pct),
      F('cropR', 'Справа', 0, 0.9, 0.001, pct),
      F('cropT', 'Сверху', 0, 0.9, 0.001, pct),
      F('cropB', 'Снизу', 0, 0.9, 0.001, pct),
    ],
  },
  {
    g: 'mask',
    eventOnly: true,
    fields: [
      F('maskX', 'Центр X', 0, 1, 0.001, pct),
      F('maskY', 'Центр Y', 0, 1, 0.001, pct),
      F('maskW', 'Ширина', 0.02, 1.5, 0.001, pct),
      F('maskH', 'Высота', 0.02, 1.5, 0.001, pct),
      F('maskFeather', 'Растушёвка', 0, 0.25, 0.001, pct),
    ],
  },
]

/** Значения группы из текущего состояния (для записи ключа). */
function groupValues(m: Motion, g: PcGroup): Partial<Motion> {
  const out: Record<string, unknown> = {}
  for (const f of PC_GROUPS[g].fields) out[f] = m[f]
  return out as Partial<Motion>
}

/**
 * Плавающая панель Track Motion (дорожка) и Pan/Crop (событие).
 * У Pan/Crop отдельные дорожки ключевых кадров для положения, масштаба, поворота, обрезки и маски.
 * Немодальная: можно двигать курсор и смотреть результат в превью.
 */
export function MotionPanel() {
  const target = useEditor((s) => s.motionTarget)
  const track = useEditor((s) => (target?.kind === 'track' ? s.doc.tracks.find((t) => t.id === target.id) : undefined))
  const event = useEditor((s) => (target?.kind === 'event' ? s.doc.events.find((e) => e.id === target.id) : undefined))
  const cursor = useEditor((s) => s.cursor)
  const fps = useEditor((s) => s.project.fps)
  const project = useEditor((s) => s.project)
  const frameRef = useRef<HTMLDivElement>(null)

  if (!target || (!track && !event)) return null

  const isEvent = !!event
  const kfs: Keyframe[] = event?.panCrop ?? []
  const local = event ? Math.max(0, Math.min(event.length, cursor - event.start)) : 0
  const cur: Motion = event ? motionAt(kfs, local) : (track!.motion ?? IDENTITY)
  const eps = 0.5 / fps
  const groupKeys = (g: PcGroup) => kfs.filter((k) => keyHas(k, g))
  const onKey = (g: PcGroup) => groupKeys(g).some((k) => Math.abs(k.t - local) < eps)

  /** Записать изменение: у дорожки — сразу, у события — в ключ своей группы. */
  const writeGroup = (g: PcGroup, m: Motion, label?: string) => {
    if (track) return setTrackMotion(track.id, m, label)
    const e = event!
    const gk = groupKeys(g)
    const vals = groupValues(m, g)
    let next: Keyframe[]
    // пока у группы не больше одного ключа — правим его (анимации нет); иначе ключ в позиции курсора
    if (gk.length <= 1) next = setGroupKey(gk.length ? removeGroupKey(kfs, gk[0].t, g, eps) : kfs, 0, vals, eps)
    else next = setGroupKey(kfs, q(local), vals, eps)
    setPanCrop(e.id, next, label)
  }
  const patch = (p: Partial<Motion>, label?: string) => {
    const g = groupOf(Object.keys(p)[0] as keyof Motion)
    writeGroup(g, { ...cur, ...p }, label)
  }

  const addKey = (g: PcGroup) => {
    if (!event) return
    let base = kfs
    // первый ключ группы появляется в начале события — тогда второй даст анимацию
    if (!groupKeys(g).length) base = setGroupKey(base, 0, groupValues(cur, g), eps)
    setPanCrop(event.id, setGroupKey(base, q(local), groupValues(cur, g), eps), `Ключ: ${PC_GROUPS[g].label.toLowerCase()}`)
  }
  const delKey = (g: PcGroup) => event && setPanCrop(event.id, removeGroupKey(kfs, local, g, eps), 'Удаление ключа')
  const jumpKey = (dir: 1 | -1) => {
    if (!event) return
    const k = dir > 0 ? kfs.find((x) => x.t > local + 1e-6) : [...kfs].reverse().find((x) => x.t < local - 1e-6)
    if (k) setCursor(event.start + k.t)
  }

  // перетаскивание ромба ключа по дорожке группы
  const dragKey = (down: React.PointerEvent, g: PcGroup, t0: number) => {
    if (!event) return
    down.stopPropagation()
    const strip = (down.currentTarget as HTMLElement).parentElement!.getBoundingClientRect()
    const e = event
    let from = t0
    beginGesture()
    const move = (pe: PointerEvent) => {
      const t = q(Math.max(0, Math.min(e.length, ((pe.clientX - strip.left) / strip.width) * e.length)))
      if (Math.abs(t - from) < 1e-6) return
      liveUpdate((d) => ({
        ...d,
        events: d.events.map((x) => (x.id === e.id ? { ...x, panCrop: moveGroupKey(x.panCrop ?? [], from, t, g, eps) } : x)),
      }))
      from = t
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      endGesture('Перемещение ключа')
      setCursor(e.start + from)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // перетаскивание рамки (положение) или маски в миниатюре кадра
  const dragFrame = (down: React.PointerEvent, what: 'pos' | 'mask') => {
    down.stopPropagation()
    const box = frameRef.current!.getBoundingClientRect()
    const s0 = { ...cur }
    beginGesture()
    const move = (pe: PointerEvent) => {
      const dx = (pe.clientX - down.clientX) / box.width
      const dy = (pe.clientY - down.clientY) / box.height
      if (what === 'pos') patch({ x: Math.max(-1, Math.min(1, s0.x + dx)), y: Math.max(-1, Math.min(1, s0.y + dy)) })
      else {
        // сдвиг мыши переводится в систему координат кадра: обратный поворот и масштаб (в пикселях, затем в доли)
        const a = (-s0.rotation * Math.PI) / 180
        const px = dx * box.width
        const py = dy * box.height
        const lx = (px * Math.cos(a) - py * Math.sin(a)) / s0.scale / box.width
        const ly = (px * Math.sin(a) + py * Math.cos(a)) / s0.scale / box.height
        patch({ maskX: Math.max(0, Math.min(1, (s0.maskX ?? 0.5) + lx)), maskY: Math.max(0, Math.min(1, (s0.maskY ?? 0.5) + ly)) })
      }
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      endGesture(what === 'mask' ? 'Маска' : isEvent ? 'Pan/Crop' : 'Движение дорожки')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const aspect = project.width / project.height
  const fw = 320
  const fh = Math.round(fw / aspect)
  const maskOn = !!cur.mask && cur.mask !== 'none'

  const setShape = (shape: MaskShape) => patch({ mask: shape }, 'Маска: фигура')

  return (
    <div className="fixed top-16 left-3 z-40 flex max-h-[calc(100vh-5rem)] w-[372px] flex-col rounded-lg border bg-popover shadow-2xl">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
        <Move className="size-3.5 text-muted-foreground" />
        <span className="truncate text-xs font-medium">
          {isEvent ? `Pan/Crop — ${event!.name || 'событие'}` : `Движение дорожки — ${track!.name || 'Видео'}`}
        </span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={() => useEditor.setState({ motionTarget: null })}>
          <X className="size-3.5" />
        </button>
      </div>

      <div className="min-h-0 overflow-y-auto p-3">
        <div
          ref={frameRef}
          className="relative mx-auto overflow-hidden rounded border border-white/10 bg-[repeating-conic-gradient(#202227_0_25%,#18191d_0_50%)] bg-[length:16px_16px]"
          style={{ width: fw, height: fh }}
        >
          <div
            onPointerDown={(e) => dragFrame(e, 'pos')}
            className="absolute inset-0 cursor-move border-2 border-primary/90 bg-primary/15"
            style={{ transform: `translate(${cur.x * fw}px, ${cur.y * fh}px) rotate(${cur.rotation}deg) scale(${cur.scale})` }}
          >
            <div className="absolute top-1/2 left-1/2 size-3 -translate-1/2 rounded-full border-2 border-primary" />
            <span className="absolute top-1 left-1.5 text-[10px] font-medium text-primary">F</span>
            {maskOn && (
              <div
                onPointerDown={(e) => dragFrame(e, 'mask')}
                title="Перетащите, чтобы сдвинуть маску"
                className={cn(
                  'absolute -translate-1/2 cursor-grab border-2 border-dashed border-amber-300',
                  cur.mask === 'ellipse' && 'rounded-[50%]',
                  cur.maskInvert ? 'bg-black/40' : 'bg-amber-300/10',
                )}
                style={{
                  left: `${(cur.maskX ?? 0.5) * 100}%`,
                  top: `${(cur.maskY ?? 0.5) * 100}%`,
                  width: `${(cur.maskW ?? 0.6) * 100}%`,
                  height: `${(cur.maskH ?? 0.6) * 100}%`,
                }}
              />
            )}
          </div>
        </div>

        {isEvent && (
          <div className="mt-3 rounded-md border p-2">
            <div className="mb-1.5 flex items-center gap-0.5 text-[11px]">
              <span className="text-muted-foreground">Ключевые кадры</span>
              <ToolBtn tip="Предыдущий ключ" onClick={() => jumpKey(-1)}>
                <ChevronLeft />
              </ToolBtn>
              <ToolBtn tip="Следующий ключ" onClick={() => jumpKey(1)}>
                <ChevronRight />
              </ToolBtn>
              <span className="ml-auto font-tc text-[10px]">{formatTimecode(local, fps)}</span>
            </div>
            <div className="space-y-1">
              {(Object.keys(PC_GROUPS) as PcGroup[]).map((g) => (
                <div key={g} className="flex items-center gap-1 text-[10px]">
                  <span className="w-[68px] shrink-0 truncate text-muted-foreground">{PC_GROUPS[g].label}</span>
                  <div
                    className="relative h-4 flex-1 cursor-pointer rounded bg-muted"
                    onPointerDown={(pe) => {
                      const r = pe.currentTarget.getBoundingClientRect()
                      setCursor(event!.start + q(((pe.clientX - r.left) / r.width) * event!.length))
                    }}
                  >
                    {groupKeys(g).map((k) => (
                      <button
                        key={k.t}
                        title={formatTimecode(k.t, fps)}
                        onPointerDown={(pe) => dragKey(pe, g, k.t)}
                        className={cn(
                          'absolute top-1/2 size-2.5 -translate-1/2 rotate-45 cursor-ew-resize border border-black/60',
                          Math.abs(k.t - local) < eps ? 'bg-white' : 'bg-amber-300',
                        )}
                        style={{ left: `${(k.t / event!.length) * 100}%` }}
                      />
                    ))}
                    <div className="pointer-events-none absolute inset-y-0 w-px bg-white" style={{ left: `${(local / event!.length) * 100}%` }} />
                  </div>
                  <ToolBtn tip={`Ключ «${PC_GROUPS[g].label}» в позиции курсора`} active={onKey(g)} onClick={() => addKey(g)}>
                    <Diamond />
                  </ToolBtn>
                  <ToolBtn tip="Удалить ключ под курсором" disabled={!onKey(g)} onClick={() => delKey(g)}>
                    <Trash2 />
                  </ToolBtn>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-3 space-y-3">
          {SECTIONS.filter((s) => isEvent || !s.eventOnly).map((s) => (
            <div key={s.g} className="space-y-2">
              <div className="flex items-center gap-1 text-[11px] font-medium">
                {PC_GROUPS[s.g].label}
                {s.g === 'mask' && (
                  <div className="ml-auto flex items-center gap-0.5">
                    <ToolBtn tip="Без маски" active={!maskOn} onClick={() => setShape('none')}>
                      <X />
                    </ToolBtn>
                    <ToolBtn tip="Прямоугольная маска" active={cur.mask === 'rect'} onClick={() => setShape('rect')}>
                      <Square />
                    </ToolBtn>
                    <ToolBtn tip="Эллиптическая маска" active={cur.mask === 'ellipse'} onClick={() => setShape('ellipse')}>
                      <Circle />
                    </ToolBtn>
                    <label className="ml-1 flex items-center gap-1 font-normal">
                      <input
                        type="checkbox"
                        className="accent-primary"
                        checked={!!cur.maskInvert}
                        disabled={!maskOn}
                        onChange={(ev) => patch({ maskInvert: ev.target.checked }, 'Маска: инверсия')}
                      />
                      Инверсия
                    </label>
                  </div>
                )}
              </div>
              {(s.g !== 'mask' || maskOn) &&
                s.fields.map((f) => (
                  <div key={f.k} className="flex items-center gap-2 text-[11px]">
                    <span className="w-20 shrink-0 whitespace-nowrap text-muted-foreground">{f.label}</span>
                    <Slider
                      min={f.min}
                      max={f.max}
                      step={f.step}
                      value={[(cur[f.k] as number | undefined) ?? 0]}
                      onPointerDown={beginGesture}
                      onValueChange={([v]) => patch({ [f.k]: v })}
                      onValueCommit={() => endGesture(`${PC_GROUPS[s.g].label}: ${f.label.toLowerCase()}`)}
                      className="flex-1"
                    />
                    <span className="w-12 shrink-0 text-right tabular">{f.fmt((cur[f.k] as number | undefined) ?? 0)}</span>
                  </div>
                ))}
            </div>
          ))}
        </div>

        <div className="mt-3 flex justify-between">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => (event ? setPanCrop(event.id, [], 'Сброс Pan/Crop') : setTrackMotion(track!.id, IDENTITY, 'Сброс движения'))}
          >
            <RotateCcw /> Сбросить
          </Button>
          <Button size="xs" variant="secondary" onClick={() => useEditor.setState({ motionTarget: null })}>
            Готово
          </Button>
        </div>
      </div>
    </div>
  )
}
