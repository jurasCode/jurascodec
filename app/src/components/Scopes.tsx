import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { player } from '@/engine/player'
import { cn } from '@/lib/utils'
import { useEditor } from '@/store/editor'

export type Mode = 'waveform' | 'parade' | 'histogram' | 'vector'
export const MODES: { id: Mode; label: string }[] = [
  { id: 'waveform', label: 'Яркость' },
  { id: 'parade', label: 'RGB-парад' },
  { id: 'histogram', label: 'Гистограмма' },
  { id: 'vector', label: 'Вектороскоп' },
]
const W = 320
const H = 180

/**
 * Видеоскопы по текущему кадру превью: осциллограф яркости, RGB-парад, гистограмма, вектороскоп (BT.709).
 * Кадр берётся из рендера плеера в уменьшенном размере и обновляется ~8 раз в секунду.
 */
export function ScopesPanel({ onClose }: { onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('waveform')
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const src = document.createElement('canvas')
    let last: unknown[] = []
    const tick = () => {
      const s = useEditor.getState()
      // перерисовка только при смене кадра, правке или во время воспроизведения
      const key = [s.cursor, s.doc, s.media, s.project]
      if (!s.playing && key.every((v, i) => v === last[i])) return
      last = key
      const { width, height } = s.project
      const sw = 256
      const sh = Math.max(1, Math.round((256 * height) / width))
      player.render(src, { size: { w: sw, h: sh } })
      const d = src.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, sw, sh).data
      draw(ref.current!, mode, d, sw, sh)
    }
    tick()
    const id = setInterval(tick, 125)
    return () => clearInterval(id)
  }, [mode])

  return (
    <div className="absolute top-2 right-2 z-20 rounded-md border bg-popover/95 shadow-xl">
      <div className="flex h-6 items-center gap-0.5 border-b px-1">
        {MODES.map((m) => (
          <button
            key={m.id}
            onClick={() => setMode(m.id)}
            className={cn('rounded px-1.5 py-0.5 text-[10px]', mode === m.id ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            {m.label}
          </button>
        ))}
        <button className="ml-auto px-1 text-muted-foreground hover:text-foreground" onClick={onClose}>
          <X className="size-3" />
        </button>
      </div>
      <canvas ref={ref} width={W} height={H} style={{ width: W, height: H }} />
    </div>
  )
}

export function draw(c: HTMLCanvasElement, mode: Mode, d: Uint8ClampedArray, sw: number, sh: number) {
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#0b0c0e'
  ctx.fillRect(0, 0, W, H)
  const img = ctx.getImageData(0, 0, W, H)
  const o = img.data
  const plot = (x: number, y: number, r: number, g: number, b: number) => {
    const xi = x | 0
    const yi = y | 0
    if (xi < 0 || yi < 0 || xi >= W || yi >= H) return
    const i = (yi * W + xi) * 4
    o[i] = Math.min(255, o[i] + r)
    o[i + 1] = Math.min(255, o[i + 1] + g)
    o[i + 2] = Math.min(255, o[i + 2] + b)
  }
  const n = sw * sh
  if (mode === 'waveform' || mode === 'parade') {
    for (let p = 0; p < n; p++) {
      const x = p % sw
      const r = d[p * 4]
      const g = d[p * 4 + 1]
      const b = d[p * 4 + 2]
      if (mode === 'waveform') {
        const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
        plot((x / sw) * W, H - 1 - (y / 255) * (H - 1), 24, 40, 24)
      } else {
        const cw = W / 3
        plot((x / sw) * cw, H - 1 - (r / 255) * (H - 1), 45, 8, 8)
        plot(cw + (x / sw) * cw, H - 1 - (g / 255) * (H - 1), 8, 45, 8)
        plot(2 * cw + (x / sw) * cw, H - 1 - (b / 255) * (H - 1), 10, 14, 50)
      }
    }
  } else if (mode === 'vector') {
    const R = H / 2 - 6
    for (let p = 0; p < n; p++) {
      const r = d[p * 4] / 255
      const g = d[p * 4 + 1] / 255
      const b = d[p * 4 + 2] / 255
      const cb = -0.1146 * r - 0.3854 * g + 0.5 * b
      const cr = 0.5 * r - 0.4542 * g - 0.0458 * b
      plot(W / 2 + cb * 2 * R, H / 2 - cr * 2 * R, 18, 36, 22)
    }
  } else {
    const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]
    for (let p = 0; p < n; p++) for (let ch = 0; ch < 3; ch++) hist[ch][d[p * 4 + ch]]++
    let max = 1
    for (const h of hist) for (let i = 1; i < 255; i++) max = Math.max(max, h[i])
    const cols = [[200, 40, 40], [40, 200, 40], [50, 80, 230]]
    for (let ch = 0; ch < 3; ch++)
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * (W - 1)
        const top = H - Math.min(H, (hist[ch][i] / max) * (H - 4))
        for (let y = H - 1; y >= top; y--) plot(x, y, cols[ch][0] * 0.5, cols[ch][1] * 0.5, cols[ch][2] * 0.5)
      }
  }
  ctx.putImageData(img, 0, 0)
  // разметка
  ctx.strokeStyle = 'rgba(255,255,255,0.12)'
  ctx.fillStyle = 'rgba(255,255,255,0.35)'
  ctx.font = '9px system-ui'
  ctx.lineWidth = 1
  if (mode === 'vector') {
    const R = H / 2 - 6
    ctx.beginPath()
    ctx.arc(W / 2, H / 2, R, 0, Math.PI * 2)
    ctx.moveTo(W / 2 - R, H / 2)
    ctx.lineTo(W / 2 + R, H / 2)
    ctx.moveTo(W / 2, H / 2 - R)
    ctx.lineTo(W / 2, H / 2 + R)
    ctx.stroke()
    // мишени основных цветов 75 %
    const targets: [string, number, number, number][] = [['R', 0.75, 0, 0], ['G', 0, 0.75, 0], ['B', 0, 0, 0.75], ['Cy', 0, 0.75, 0.75], ['Mg', 0.75, 0, 0.75], ['Yl', 0.75, 0.75, 0]]
    for (const [l, r, g, b] of targets) {
      const cb = -0.1146 * r - 0.3854 * g + 0.5 * b
      const cr = 0.5 * r - 0.4542 * g - 0.0458 * b
      const x = W / 2 + cb * 2 * R
      const y = H / 2 - cr * 2 * R
      ctx.strokeRect(x - 4, y - 4, 8, 8)
      ctx.fillText(l, x + 6, y + 3)
    }
    // линия тона кожи
    ctx.beginPath()
    ctx.moveTo(W / 2, H / 2)
    ctx.lineTo(W / 2 - R * 0.55, H / 2 - R * 0.84)
    ctx.stroke()
  } else if (mode !== 'histogram') {
    for (const v of [0, 25, 50, 75, 100]) {
      const y = H - 1 - (v / 100) * (H - 1)
      ctx.beginPath()
      ctx.moveTo(0, y + 0.5)
      ctx.lineTo(W, y + 0.5)
      ctx.stroke()
      ctx.fillText(String(v), 2, Math.max(9, y - 2))
    }
  }
}
