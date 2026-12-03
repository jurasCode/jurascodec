import { useRef } from 'react'
import { Slider } from '@/components/ui/slider'

const S = 76

/** Цветовое колесо: точка задаёт оттенок и силу сдвига, ползунок — яркость диапазона; двойной щелчок — сброс. */
export function ColorWheel({
  label,
  x,
  y,
  l,
  onBegin,
  onLive,
  onCommit,
}: {
  label: string
  x: number
  y: number
  l: number
  onBegin: () => void
  onLive: (p: { x?: number; y?: number; l?: number }) => void
  onCommit: (label: string, p?: { x: number; y: number; l: number }) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const at = (ev: { clientX: number; clientY: number }) => {
    const r = ref.current!.getBoundingClientRect()
    let px = ((ev.clientX - r.left) / r.width) * 2 - 1
    let py = -(((ev.clientY - r.top) / r.height) * 2 - 1)
    const d = Math.hypot(px, py)
    if (d > 1) {
      px /= d
      py /= d
    }
    return { x: px, y: py }
  }
  const drag = (down: React.PointerEvent) => {
    onBegin()
    onLive(at(down))
    const move = (pe: PointerEvent) => onLive(at(pe))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      onCommit(`${label}: оттенок`)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return (
    <div className="flex w-[84px] flex-col items-center gap-1">
      <span className="text-[10px] text-muted-foreground">{label}</span>
      <div
        ref={ref}
        className="relative cursor-crosshair rounded-full border"
        style={{
          width: S,
          height: S,
          // 0° — красный справа, далее против часовой: жёлтый, зелёный, голубой, синий, пурпурный
          background: 'radial-gradient(circle, rgba(40,40,40,1) 0%, rgba(40,40,40,0) 70%), conic-gradient(from 90deg, #f44 0deg, #f4f 60deg, #44f 120deg, #4ff 180deg, #4f4 240deg, #ff4 300deg, #f44 360deg)',
        }}
        onPointerDown={drag}
        onDoubleClick={() => onCommit(`${label}: сброс`, { x: 0, y: 0, l })}
      >
        <span
          className="pointer-events-none absolute size-2.5 -translate-1/2 rounded-full border-2 border-white shadow"
          style={{ left: `${(x + 1) * 50}%`, top: `${(1 - y) * 50}%` }}
        />
      </div>
      <Slider
        min={-1}
        max={1}
        step={0.01}
        value={[l]}
        onPointerDown={onBegin}
        onValueChange={([v]) => onLive({ l: v })}
        onValueCommit={() => onCommit(`${label}: яркость`)}
        onDoubleClick={() => onCommit(`${label}: сброс яркости`, { x, y, l: 0 })}
        className="w-full"
      />
    </div>
  )
}
