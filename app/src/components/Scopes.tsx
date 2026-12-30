import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { player } from '@/engine/player'
import { cn } from '@/lib/utils'
import { useEditor } from '@/store/editor'
import { draw, MODES, type Mode } from '@/lib/scopes'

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
      if(document.hidden)return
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
