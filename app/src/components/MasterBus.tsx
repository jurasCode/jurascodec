import { useEffect, useRef } from 'react'
import { Volume2, VolumeX } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { ToolBtn } from '@/components/ToolBtn'
import { player } from '@/engine/player'
import { cn } from '@/lib/utils'
import { useEditor } from '@/store/editor'
import { BusStrips } from '@/components/BusStrips'

const DB_MIN = -60
const SCALE = [6, 0, -6, -12, -18, -24, -30, -36, -42, -48, -54]

const toDb = (v: number) => (v <= 0 ? -Infinity : 20 * Math.log10(v))
const dbToY = (db: number, h: number) => {
  const c = Math.max(DB_MIN, Math.min(6, db))
  return h - ((c - DB_MIN) / (6 - DB_MIN)) * h
}
// фейдер: 0..1 позиция → усиление (кубическая кривая, 0 dB ≈ 0.83, максимум +6 dB)
const posToGain = (p: number) => (p <= 0 ? 0 : 2 * p ** 3.8)
const gainToPos = (g: number) => (g <= 0 ? 0 : (g / 2) ** (1 / 3.8))

/** Окно мастер-шины: стерео-индикаторы уровня с удержанием пика и фейдер. */
export function MasterBus() {
  const level = useEditor((s) => s.masterLevel)
  const mute = useEditor((s) => s.masterMute)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const peakText = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let raf = 0
    const hold = [-Infinity, -Infinity]
    const holdT = [0, 0]
    const smooth = [DB_MIN, DB_MIN]
    let maxPeak = -Infinity
    const draw = () => {
      const c = canvasRef.current
      if (c) {
        const dpr = devicePixelRatio
        const w = c.clientWidth
        const h = c.clientHeight
        if (c.width !== w * dpr || c.height !== h * dpr) {
          c.width = w * dpr
          c.height = h * dpr
        }
        const ctx = c.getContext('2d')!
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, w, h)
        const lv = player.levels()
        const now = performance.now()
        const bw = (w - 3) / 2
        for (let ch = 0; ch < 2; ch++) {
          const db = toDb(lv[ch])
          smooth[ch] = db > smooth[ch] ? db : Math.max(DB_MIN, smooth[ch] - 0.9)
          if (db > hold[ch] || now - holdT[ch] > 1500) {
            hold[ch] = db
            holdT[ch] = now
          }
          if (db > maxPeak) maxPeak = db
          const x = ch * (bw + 3)
          ctx.fillStyle = 'rgba(255,255,255,0.06)'
          ctx.fillRect(x, 0, bw, h)
          const grad = ctx.createLinearGradient(0, h, 0, 0)
          grad.addColorStop(0, '#22c55e')
          grad.addColorStop(0.72, '#a3e635')
          grad.addColorStop(0.86, '#facc15')
          grad.addColorStop(0.92, '#ef4444')
          ctx.fillStyle = grad
          const y = dbToY(smooth[ch], h)
          ctx.fillRect(x, y, bw, h - y)
          if (Number.isFinite(hold[ch]) && hold[ch] > DB_MIN) {
            ctx.fillStyle = hold[ch] > 0 ? '#ef4444' : '#e5e5e5'
            ctx.fillRect(x, dbToY(hold[ch], h), bw, 1.5)
          }
        }
        if (peakText.current)
          peakText.current.textContent = Number.isFinite(maxPeak) ? maxPeak.toFixed(1) : '-Inf'
      }
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    const reset = () => (maxPeak = -Infinity)
    peakText.current?.addEventListener('click', reset)
    return () => cancelAnimationFrame(raf)
  }, [])

  const db = toDb(level)

  return (
    <div className="flex h-full flex-col bg-card">
      <div className="flex h-7 shrink-0 items-center gap-0.5 border-b px-1">
        <ToolBtn tip={mute ? 'Включить звук' : 'Заглушить мастер'} active={mute} onClick={() => useEditor.setState({ masterMute: !mute })}>
          {mute ? <VolumeX /> : <Volume2 />}
        </ToolBtn>
        <span className="ml-1 text-[11px] font-medium">Мастер</span>
      </div>
      <div className="flex min-h-0 flex-1 gap-1.5 overflow-x-auto px-2 py-2">
        <BusStrips />
        <div className="flex flex-col items-center gap-1">
          <Slider
            orientation="vertical"
            min={0}
            max={1}
            step={0.001}
            value={[gainToPos(level)]}
            onValueChange={([p]) => useEditor.setState({ masterLevel: posToGain(p) })}
            onDoubleClick={() => useEditor.setState({ masterLevel: 1 })}
            className="min-h-0 flex-1"
            title="Двойной щелчок — 0 dB"
          />
        </div>
        <div className="relative flex min-h-0 flex-1 gap-1">
          <canvas ref={canvasRef} className="h-full w-6" />
          <div className="relative h-full w-5 text-[9px] text-muted-foreground">
            {SCALE.map((d) => (
              <span
                key={d}
                className="absolute right-0 -translate-y-1/2 tabular"
                style={{ top: `${((6 - d) / (6 - DB_MIN)) * 100}%` }}
              >
                {d > 0 ? `+${d}` : d}
              </span>
            ))}
          </div>
        </div>
      </div>
      <div className="grid shrink-0 grid-cols-2 border-t text-center text-[10px] tabular">
        <span className={cn('py-1', db > 0 && 'text-amber-400')} title="Уровень фейдера, dB">
          {Number.isFinite(db) ? db.toFixed(1) : '-Inf'}
        </span>
        <span ref={peakText} className="cursor-pointer border-l py-1" title="Пиковый уровень (щелчок — сброс)">
          -Inf
        </span>
      </div>
      <div className="h-7 shrink-0 border-t px-2 text-[11px] leading-7 text-muted-foreground">Мастер-шина</div>
    </div>
  )
}
