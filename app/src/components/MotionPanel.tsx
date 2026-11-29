import { useRef } from 'react'
import { ChevronLeft, ChevronRight, Diamond, Move, RotateCcw, Trash2, X } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { Button } from '@/components/ui/button'
import { ToolBtn } from '@/components/ToolBtn'
import { IDENTITY, motionAt, upsertPoint } from '@/lib/automation'
import { formatTimecode } from '@/lib/time'
import { beginGesture, endGesture, q, setCursor, setPanCrop, setTrackMotion, useEditor } from '@/store/editor'
import type { Keyframe, Motion } from '@/store/types'

const pct = (v: number) => `${Math.round(v * 100)}%`
const FIELDS: { k: keyof Motion; label: string; min: number; max: number; step: number; fmt: (v: number) => string; eventOnly?: boolean }[] = [
  { k: 'x', label: 'Позиция X', min: -1, max: 1, step: 0.001, fmt: (v) => `${Math.round(v * 100)}%` },
  { k: 'y', label: 'Позиция Y', min: -1, max: 1, step: 0.001, fmt: (v) => `${Math.round(v * 100)}%` },
  { k: 'scale', label: 'Масштаб', min: 0.05, max: 4, step: 0.005, fmt: (v) => `${Math.round(v * 100)}%` },
  { k: 'rotation', label: 'Поворот', min: -180, max: 180, step: 0.5, fmt: (v) => `${v.toFixed(1)}°` },
  { k: "cropL", label: "Обрезка слева", min: 0, max: 0.9, step: 0.001, fmt: pct, eventOnly: true },
  { k: "cropR", label: "Обрезка справа", min: 0, max: 0.9, step: 0.001, fmt: pct, eventOnly: true },
  { k: "cropT", label: "Обрезка сверху", min: 0, max: 0.9, step: 0.001, fmt: pct, eventOnly: true },
  { k: "cropB", label: "Обрезка снизу", min: 0, max: 0.9, step: 0.001, fmt: pct, eventOnly: true },
]

/**
 * Плавающая панель Track Motion (дорожка) и Pan/Crop (событие с ключевыми кадрами).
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
  const onKey = kfs.some((k) => Math.abs(k.t - local) < 0.5 / fps)

  const apply = (m: Motion, label?: string) => {
    if (track) return setTrackMotion(track.id, m, label)
    const e = event!
    const t = q(local)
    const next = kfs.length <= 1 ? [{ t: 0, ...m }] : upsertPoint(kfs, { t, ...m })
    setPanCrop(e.id, next, label)
  }
  const patch = (p: Partial<Motion>) => apply({ ...cur, ...p })

  const addKey = () => {
    if (!event) return
    const base = kfs.length ? kfs : [{ t: 0, ...cur }]
    setPanCrop(event.id, upsertPoint(base, { t: q(local), ...cur }), 'Ключевой кадр')
  }
  const delKey = () => event && setPanCrop(event.id, kfs.filter((k) => Math.abs(k.t - local) >= 0.5 / fps), 'Удаление ключа')
  const jumpKey = (dir: 1 | -1) => {
    if (!event) return
    const k = dir > 0 ? kfs.find((x) => x.t > local + 1e-6) : [...kfs].reverse().find((x) => x.t < local - 1e-6)
    if (k) setCursor(event.start + k.t)
  }

  // перетаскивание рамки в миниатюре кадра
  const dragFrame = (down: React.PointerEvent) => {
    const box = frameRef.current!.getBoundingClientRect()
    const x0 = cur.x
    const y0 = cur.y
    beginGesture()
    const move = (pe: PointerEvent) =>
      patch({
        x: Math.max(-1, Math.min(1, x0 + (pe.clientX - down.clientX) / box.width)),
        y: Math.max(-1, Math.min(1, y0 + (pe.clientY - down.clientY) / box.height)),
      })
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      endGesture(isEvent ? 'Pan/Crop' : 'Движение дорожки')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const aspect = project.width / project.height
  const fw = 288
  const fh = Math.round(fw / aspect)

  return (
    <div className="fixed top-16 left-3 z-40 w-[340px] rounded-lg border bg-popover shadow-2xl">
      <div className="flex h-8 items-center gap-1 border-b px-2">
        <Move className="size-3.5 text-muted-foreground" />
        <span className="truncate text-xs font-medium">
          {isEvent ? `Pan/Crop — ${event!.name || 'событие'}` : `Движение дорожки — ${track!.name || 'Видео'}`}
        </span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={() => useEditor.setState({ motionTarget: null })}>
          <X className="size-3.5" />
        </button>
      </div>

      <div className="p-3">
        <div
          ref={frameRef}
          className="relative mx-auto overflow-hidden rounded border border-white/10 bg-[repeating-conic-gradient(#202227_0_25%,#18191d_0_50%)] bg-[length:16px_16px]"
          style={{ width: fw, height: fh }}
        >
          <div
            onPointerDown={dragFrame}
            className="absolute inset-0 cursor-move border-2 border-primary/90 bg-primary/15"
            style={{
              transform: `translate(${cur.x * fw}px, ${cur.y * fh}px) rotate(${cur.rotation}deg) scale(${cur.scale})`,
            }}
          >
            <div className="absolute top-1/2 left-1/2 size-3 -translate-1/2 rounded-full border-2 border-primary" />
            <span className="absolute top-1 left-1.5 text-[10px] font-medium text-primary">F</span>
          </div>
        </div>

        <div className="mt-3 space-y-2.5">
          {FIELDS.filter((f) => isEvent || !f.eventOnly).map((f) => (
            <div key={f.k} className="flex items-center gap-2 text-[11px]">
              <span className="w-24 shrink-0 whitespace-nowrap text-muted-foreground">{f.label}</span>
              <Slider
                min={f.min}
                max={f.max}
                step={f.step}
                value={[cur[f.k] ?? 0]}
                onPointerDown={beginGesture}
                onValueChange={([v]) => patch({ [f.k]: v })}
                onValueCommit={() => endGesture(f.label)}
                className="flex-1"
              />
              <span className="w-12 shrink-0 text-right tabular">{f.fmt(cur[f.k] ?? 0)}</span>
            </div>
          ))}
        </div>

        {isEvent && (
          <div className="mt-3 rounded-md border p-2">
            <div className="mb-1.5 flex items-center gap-0.5 text-[11px]">
              <span className="text-muted-foreground">Ключевые кадры</span>
              <span className="ml-auto font-tc text-[10px]">{formatTimecode(local, fps)}</span>
            </div>
            <div className="relative mb-2 h-4 rounded bg-muted">
              {kfs.map((k, i) => (
                <button
                  key={i}
                  className="absolute top-1/2 size-2.5 -translate-1/2 rotate-45 border border-black/60 bg-amber-300"
                  style={{ left: `${(k.t / event!.length) * 100}%` }}
                  onClick={() => setCursor(event!.start + k.t)}
                />
              ))}
              <div className="absolute inset-y-0 w-px bg-white" style={{ left: `${(local / event!.length) * 100}%` }} />
            </div>
            <div className="flex items-center gap-0.5">
              <ToolBtn tip="Предыдущий ключ" onClick={() => jumpKey(-1)}>
                <ChevronLeft />
              </ToolBtn>
              <ToolBtn tip="Добавить ключ в позиции курсора" active={onKey} onClick={addKey}>
                <Diamond />
              </ToolBtn>
              <ToolBtn tip="Следующий ключ" onClick={() => jumpKey(1)}>
                <ChevronRight />
              </ToolBtn>
              <ToolBtn tip="Удалить ключ под курсором" disabled={!onKey} onClick={delKey}>
                <Trash2 />
              </ToolBtn>
              <span className="ml-auto text-[10px] text-muted-foreground">{kfs.length} шт.</span>
            </div>
          </div>
        )}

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
