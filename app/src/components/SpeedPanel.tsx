import { useRef } from 'react'
import { Gauge, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { beginGesture, endGesture, liveUpdate, speedAt, updateEvents, useEditor } from '@/store/editor'
import type { EnvPoint } from '@/store/types'

const W = 300
const H = 140
const MIN = 0.1
const MAX = 4
// ось скорости логарифмическая: 1× посередине
const toY = (v: number) => H - ((Math.log(v) - Math.log(MIN)) / (Math.log(MAX) - Math.log(MIN))) * H
const fromY = (y: number) => Math.exp(Math.log(MIN) + (1 - y / H) * (Math.log(MAX) - Math.log(MIN)))

/** Редактор кривой скорости события: щелчок — точка, перетаскивание — сдвиг, двойной щелчок — удалить. */
export function SpeedPanel() {
  const id = useEditor((s) => s.speedTarget)
  const e = useEditor((s) => (id ? s.doc.events.find((x) => x.id === id) : undefined))
  const ref = useRef<SVGSVGElement>(null)
  if (!id || !e) return null
  const close = () => useEditor.setState({ speedTarget: null })
  const len = e.length
  const pts: EnvPoint[] = e.speedEnv?.length ? e.speedEnv : [{ t: 0, v: 1 }, { t: len, v: 1 }]
  const write = (p: EnvPoint[], label?: string) => {
    const env = [...p].sort((a, b) => a.t - b.t)
    const flat = env.every((x) => Math.abs(x.v - 1) < 1e-3)
    const recipe = (d: import('@/store/types').Doc) => ({ ...d, events: d.events.map((x) => (x.id === e.id ? { ...x, speedEnv: flat ? undefined : env } : x)) })
    if (label) updateEvents([e.id], (x) => recipe({ tracks: [], events: [x], markers: [], regions: [] }).events[0], label)
    else liveUpdate(recipe)
  }
  const at = (ev: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect()
    const x = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width))
    const y = Math.min(H, Math.max(0, ((ev.clientY - r.top) / r.height) * H))
    return { t: x * len, v: Math.min(MAX, Math.max(MIN, fromY(y))) }
  }
  const drag = (i: number, down: React.PointerEvent) => {
    down.stopPropagation()
    beginGesture()
    const ends = i === 0 || i === pts.length - 1
    const move = (pe: PointerEvent) => {
      const p = at(pe)
      const lo = i > 0 ? pts[i - 1].t + 0.01 : 0
      const hi = i < pts.length - 1 ? pts[i + 1].t - 0.01 : len
      write(pts.map((q, j) => (j === i ? { t: ends ? q.t : Math.min(hi, Math.max(lo, p.t)), v: p.v } : q)))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      endGesture('Кривая скорости')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const preset = (name: string, p: EnvPoint[]) => write(p, `Скорость: ${name}`)
  const path = Array.from({ length: 61 }, (_, k) => {
    const t = (k / 60) * len
    return `${k ? 'L' : 'M'}${((k / 60) * W).toFixed(1)},${toY(speedAt({ speedEnv: pts }, t)).toFixed(1)}`
  }).join(' ')
  return (
    <div className="fixed top-16 left-3 z-40 w-[340px] rounded-lg border bg-popover shadow-2xl">
      <div className="flex h-8 items-center gap-1 border-b px-2">
        <Gauge className="size-3.5 text-sky-300" />
        <span className="truncate text-xs font-medium">Кривая скорости — {e.name || 'событие'}</span>
        <button className="ml-auto text-muted-foreground hover:text-foreground" onClick={close}>
          <X className="size-3.5" />
        </button>
      </div>
      <div className="space-y-2 p-3">
        <svg
          ref={ref}
          width={W}
          height={H}
          className="cursor-crosshair rounded border bg-black/40"
          onPointerDown={(ev) => {
            const p = at(ev)
            if (pts.some((q) => Math.abs(q.t - p.t) < len * 0.03)) return
            write([...pts, p], 'Точка скорости')
          }}
        >
          {[0.25, 0.5, 1, 2].map((v) => (
            <g key={v}>
              <line x1={0} x2={W} y1={toY(v)} y2={toY(v)} stroke={v === 1 ? 'rgba(255,255,255,0.3)' : 'rgba(255,255,255,0.08)'} />
              <text x={3} y={toY(v) - 2} fontSize={9} fill="rgba(255,255,255,0.45)">
                {v}×
              </text>
            </g>
          ))}
          <path d={path} fill="none" stroke="#7dd3fc" strokeWidth={1.5} />
          {pts.map((p, i) => (
            <circle
              key={i}
              cx={(p.t / len) * W}
              cy={toY(p.v)}
              r={4.5}
              fill="#7dd3fc"
              stroke="#000"
              className="cursor-grab"
              onPointerDown={(ev) => drag(i, ev)}
              onDoubleClick={(ev) => {
                ev.stopPropagation()
                if (i > 0 && i < pts.length - 1) write(pts.filter((_, j) => j !== i), 'Удаление точки скорости')
              }}
            />
          ))}
        </svg>
        <p className="text-[10px] text-muted-foreground">
          Щелчок — точка, перетаскивание — скорость, двойной щелчок — удалить. Длина события не меняется: быстрее — дальше по исходнику.
        </p>
        <div className="flex flex-wrap gap-1 text-[10px]">
          {[
            ['Замедление в середине', [{ t: 0, v: 1 }, { t: len * 0.4, v: 0.3 }, { t: len * 0.6, v: 0.3 }, { t: len, v: 1 }]],
            ['Плавный разгон', [{ t: 0, v: 0.5 }, { t: len, v: 2 }]],
            ['Плавное торможение', [{ t: 0, v: 2 }, { t: len, v: 0.5 }]],
            ['Рампа', [{ t: 0, v: 2 }, { t: len * 0.45, v: 2 }, { t: len * 0.5, v: 0.25 }, { t: len * 0.7, v: 0.25 }, { t: len * 0.75, v: 2 }, { t: len, v: 2 }]],
          ].map(([name, p]) => (
            <button key={name as string} className="rounded border px-1.5 py-0.5 hover:bg-accent" onClick={() => preset(name as string, p as EnvPoint[])}>
              {name as string}
            </button>
          ))}
        </div>
        <div className="flex justify-between">
          <Button size="xs" variant="ghost" onClick={() => preset('сброс', [{ t: 0, v: 1 }, { t: len, v: 1 }])}>
            Сбросить
          </Button>
          <Button size="xs" variant="secondary" onClick={close}>
            Готово
          </Button>
        </div>
      </div>
    </div>
  )
}
