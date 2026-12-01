import { useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { CURVE_IDENTITY, curveTable, parseCurves, type CurvePts, type Curves } from '@/lib/curves'

const CH: { k: keyof Curves; label: string; color: string }[] = [
  { k: 'm', label: 'Общая', color: '#e5e7eb' },
  { k: 'r', label: 'R', color: '#f87171' },
  { k: 'g', label: 'G', color: '#4ade80' },
  { k: 'b', label: 'B', color: '#60a5fa' },
]
const S = 176

/**
 * Редактор кривых: щелчок — новая точка, перетаскивание — сдвиг, двойной щелчок — удалить точку.
 * onLive — во время перетаскивания (без записи в историю), onCommit — по окончании.
 */
export function CurveEditor({
  value,
  onLive,
  onBegin,
  onCommit,
}: {
  value: string
  onLive: (v: string) => void
  onBegin: () => void
  onCommit: (v: string, label: string) => void
}) {
  const [ch, setCh] = useState<keyof Curves>('m')
  const ref = useRef<SVGSVGElement>(null)
  const curves = parseCurves(value)
  const pts = curves[ch]
  const ser = (c: Curves) => JSON.stringify(c)
  const withPts = (p: CurvePts) => ({ ...curves, [ch]: [...p].sort((a, b) => a[0] - b[0]) })
  const toXY = (ev: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect()
    return [Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, 1 - (ev.clientY - r.top) / r.height))] as [number, number]
  }
  const drag = (i: number, down: React.PointerEvent) => {
    down.stopPropagation()
    onBegin()
    const ends = i === 0 || i === pts.length - 1
    let cur = pts
    const move = (pe: PointerEvent) => {
      const [x, y] = toXY(pe)
      const lo = i > 0 ? pts[i - 1][0] + 0.01 : 0
      const hi = i < pts.length - 1 ? pts[i + 1][0] - 0.01 : 1
      cur = pts.map((p, j) => (j === i ? [ends ? p[0] : Math.min(hi, Math.max(lo, x)), y] : p)) as CurvePts
      onLive(ser(withPts(cur)))
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      onCommit(ser(withPts(cur)), 'Кривые')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const table = curveTable(pts)
  const path = Array.from({ length: 65 }, (_, i) => {
    const x = i / 64
    return `${i ? 'L' : 'M'}${(x * S).toFixed(1)},${((1 - table[Math.round(x * 255)]) * S).toFixed(1)}`
  }).join(' ')
  const color = CH.find((c) => c.k === ch)!.color

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-0.5">
        {CH.map((c) => (
          <button
            key={c.k}
            onClick={() => setCh(c.k)}
            className={cn('rounded px-1.5 py-0.5 text-[10px]', ch === c.k ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
            style={ch === c.k ? { color: c.color } : undefined}
          >
            {c.label}
          </button>
        ))}
        <button
          className="ml-auto text-[10px] text-muted-foreground hover:text-foreground"
          onClick={() => onCommit(ser({ ...curves, [ch]: CURVE_IDENTITY }), 'Сброс кривой')}
        >
          Сброс
        </button>
      </div>
      <svg
        ref={ref}
        width={S}
        height={S}
        className="cursor-crosshair rounded border bg-black/40"
        onPointerDown={(ev) => {
          const [x, y] = toXY(ev)
          if (pts.some((p) => Math.abs(p[0] - x) < 0.03)) return
          onCommit(ser(withPts([...pts, [x, y]])), 'Точка кривой')
        }}
      >
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g} stroke="rgba(255,255,255,0.08)">
            <line x1={g * S} y1={0} x2={g * S} y2={S} />
            <line x1={0} y1={g * S} x2={S} y2={g * S} />
          </g>
        ))}
        <line x1={0} y1={S} x2={S} y2={0} stroke="rgba(255,255,255,0.15)" strokeDasharray="3 3" />
        <path d={path} fill="none" stroke={color} strokeWidth={1.5} />
        {pts.map((p, i) => (
          <circle
            key={i}
            cx={p[0] * S}
            cy={(1 - p[1]) * S}
            r={4.5}
            fill={color}
            stroke="#000"
            className="cursor-grab"
            onPointerDown={(ev) => drag(i, ev)}
            onDoubleClick={(ev) => {
              ev.stopPropagation()
              if (i > 0 && i < pts.length - 1) onCommit(ser(withPts(pts.filter((_, j) => j !== i))), 'Удаление точки')
            }}
          />
        ))}
      </svg>
      <p className="text-[9.5px] text-muted-foreground">Щелчок — точка, перетаскивание — сдвиг, двойной щелчок — удалить</p>
    </div>
  )
}
