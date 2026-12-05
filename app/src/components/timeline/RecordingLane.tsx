// Живая запись голоса на дорожке: красный клип растёт от точки начала, внутри — пики звука в реальном времени.
import { useEffect, useRef } from 'react'
import { useVoice } from '@/lib/voice'

const STEP = 0.05 // секунд на один пик (jcenc присылает уровень 20 раз в секунду)

export function RecordingLane({ trackId, pps, height }: { trackId: string; pps: number; height: number }) {
  const rec = useVoice((s) => s.rec && s.trackId === trackId)
  const t0 = useVoice((s) => s.t0)
  const peaks = useVoice((s) => s.peaks)
  const ref = useRef<HTMLCanvasElement>(null)
  const dur = peaks.length * STEP
  const w = Math.max(2, dur * pps)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    // холст не шире 8000 точек — при сильном приближении он растягивается
    const cw = Math.min(8000, Math.ceil(w))
    const ch = Math.max(8, height - 18)
    c.width = cw
    c.height = ch
    const g = c.getContext('2d')!
    g.clearRect(0, 0, cw, ch)
    g.fillStyle = 'rgba(255,255,255,0.85)'
    const mid = ch / 2
    const k = cw / Math.max(1e-6, dur)
    for (let i = 0; i < peaks.length; i++) {
      // уровень в дБ-подобной шкале: тихая речь тоже видна
      const v = Math.min(1, Math.sqrt(peaks[i]))
      const x = i * STEP * k
      const bw = Math.max(1, STEP * k - 0.5)
      const h = Math.max(1, v * (ch - 2))
      g.fillRect(x, mid - h / 2, bw, h)
    }
  }, [peaks, w, dur, height])
  if (!rec) return null
  return (
    <div
      className="pointer-events-none absolute top-0 z-10 overflow-hidden rounded-sm border border-red-400 bg-red-500/35"
      style={{ left: t0 * pps, width: w, height: height - 1 }}
    >
      <div className="flex h-4 items-center gap-1 bg-red-600/80 px-1 text-[10px] font-medium text-white">
        <span className="size-1.5 animate-pulse rounded-full bg-white" />
        Запись {dur.toFixed(1)} с
      </div>
      <canvas ref={ref} className="block" style={{ width: w, height: Math.max(8, height - 18) }} />
    </div>
  )
}
