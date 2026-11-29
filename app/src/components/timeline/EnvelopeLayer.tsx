import { memo } from 'react'
import { envAt, upsertPoint } from '@/lib/automation'
import { beginGesture, endGesture, q, setEnvelope, useEditor, type EnvKind } from '@/store/editor'
import type { EnvPoint, Track } from '@/store/types'

const PAD = 5

const COLORS: Record<EnvKind, string> = { levelEnv: '#60a5fa', panEnv: '#f87171' }

function fmt(kind: EnvKind, track: Track, v: number) {
  if (kind === 'panEnv') return Math.abs(v) < 0.005 ? 'Центр' : `${Math.round(Math.abs(v) * 100)}% ${v < 0 ? 'Л' : 'П'}`
  if (track.kind === 'video') return `${Math.round(v * 100)}%`
  return v <= 0.0001 ? '-Inf dB' : `${(20 * Math.log10(v)).toFixed(1)} dB`
}

/** Огибающие дорожки поверх событий: двойной щелчок по линии — новая точка, перетаскивание — правка, ПКМ — удаление. */
export const EnvelopeLayer = memo(function EnvelopeLayer({ track, pps, width }: { track: Track; pps: number; width: number }) {
  const show = useEditor((s) => s.showEnvelopes)
  if (!show) return null
  const kinds = (['levelEnv', 'panEnv'] as EnvKind[]).filter((k) => track[k]?.length)
  if (!kinds.length) return null
  const h = track.height
  return (
    <svg className="pointer-events-none absolute inset-0 z-[3] overflow-visible" width={width} height={h}>
      {kinds.map((k) => (
        <Env key={k} kind={k} track={track} pts={track[k]!} pps={pps} width={width} h={h} />
      ))}
    </svg>
  )
})

function Env({ kind, track, pts, pps, width, h }: { kind: EnvKind; track: Track; pts: EnvPoint[]; pps: number; width: number; h: number }) {
  const span = h - PAD * 2
  const toY = (v: number) => (kind === 'panEnv' ? PAD + (1 - (v + 1) / 2) * span : PAD + (1 - v) * span)
  const fromY = (y: number) => {
    const n = Math.max(0, Math.min(1, 1 - (y - PAD) / span))
    return kind === 'panEnv' ? n * 2 - 1 : n
  }
  const color = COLORS[kind]
  const line = [`0,${toY(pts[0].v)}`, ...pts.map((p) => `${p.t * pps},${toY(p.v)}`), `${width},${toY(pts[pts.length - 1].v)}`].join(' ')

  const local = (ev: { clientX: number; clientY: number }, svg: SVGSVGElement) => {
    const r = svg.getBoundingClientRect()
    return { t: Math.max(0, (ev.clientX - r.left) / pps), y: ev.clientY - r.top }
  }

  const dragPoint = (i: number, down: React.PointerEvent<SVGCircleElement>) => {
    down.stopPropagation()
    if (down.button !== 0) return
    const svg = down.currentTarget.ownerSVGElement!
    beginGesture()
    const move = (pe: PointerEvent) => {
      const cur = useEditor.getState().doc.tracks.find((t) => t.id === track.id)?.[kind]
      if (!cur) return
      const { t, y } = local(pe, svg)
      const lo = i > 0 ? cur[i - 1].t : 0
      const hi = i < cur.length - 1 ? cur[i + 1].t : Infinity
      const next = cur.slice()
      next[i] = { t: Math.min(hi, Math.max(lo, q(t))), v: fromY(y) }
      setEnvelope(track.id, kind, next)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      endGesture('Точка огибающей')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <g>
      <polyline points={line} fill="none" stroke={color} strokeWidth={1.5} />
      {/* широкая невидимая линия для попадания мышью */}
      <polyline
        points={line}
        fill="none"
        stroke="transparent"
        strokeWidth={10}
        className="pointer-events-auto cursor-copy"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          const { t } = local(e, e.currentTarget.ownerSVGElement!)
          const tt = q(t)
          setEnvelope(track.id, kind, upsertPoint(pts, { t: tt, v: envAt(pts, tt, 1) }), 'Точка огибающей')
        }}
      >
        <title>Двойной щелчок — добавить точку</title>
      </polyline>
      {pts.map((p, i) => (
        <circle
          key={i}
          cx={p.t * pps}
          cy={toY(p.v)}
          r={4}
          fill="#0b0c0f"
          stroke={color}
          strokeWidth={1.5}
          className="pointer-events-auto cursor-move"
          onPointerDown={(e) => dragPoint(i, e)}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            if (pts.length > 1) setEnvelope(track.id, kind, pts.filter((_, j) => j !== i), 'Удаление точки огибающей')
          }}
        >
          <title>{`${fmt(kind, track, p.v)} — ПКМ: удалить`}</title>
        </circle>
      ))}
    </g>
  )
}
