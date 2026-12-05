import { memo } from 'react'
import { formatRuler } from '@/lib/time'
import { useEditor } from '@/store/editor'

import { MARKER_BAR_H, RULER_H, rulerSteps } from "./rulerMath"

interface Props {
  width: number
  pps: number
  viewLeft: number
  viewRight: number
  onMarkerBarDown: (e: React.PointerEvent) => void
  onRulerDown: (e: React.PointerEvent) => void
}

export const Ruler = memo(function Ruler({ width, pps, viewLeft, viewRight, onMarkerBarDown, onRulerDown }: Props) {
  const fps = useEditor((s) => s.project.fps)
  const markers = useEditor((s) => s.doc.markers)
  const regions = useEditor((s) => s.doc.regions)
  const timeSel = useEditor((s) => s.timeSel)
  const loop = useEditor((s) => s.loop)
  const cache = useEditor((s) => s.previewCache)
  const { major, minor } = rulerSteps(pps, fps)
  const withFrames = major < 1

  const ticks = []
  const t0 = Math.max(0, Math.floor(viewLeft / pps / minor) * minor)
  const t1 = viewRight / pps
  for (let i = 0, t = t0; t <= t1 && i < 2000; i++, t = t0 + i * minor) {
    const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6
    const x = t * pps
    ticks.push(
      <div
        key={t.toFixed(5)}
        className={isMajor ? 'absolute bottom-0 h-2.5 w-px bg-foreground/50' : 'absolute bottom-0 h-1 w-px bg-foreground/25'}
        style={{ left: x }}
      />,
    )
    if (isMajor)
      ticks.push(
        <span key={`l${t.toFixed(5)}`} className="absolute top-1 pl-1 text-[10px] text-muted-foreground tabular" style={{ left: x }}>
          {formatRuler(t, fps, withFrames)}
        </span>,
      )
  }

  return (
    <div className="relative shrink-0 bg-[oklch(0.215_0.005_265)]" style={{ width, height: RULER_H }}>
      {cache && (
        <div
          className="pointer-events-none absolute bottom-0 h-[3px]"
          title="Кэш превью"
          style={{ left: cache.start * pps, width: Math.max(1, (cache.target - cache.start) * pps) }}
        >
          <div className="absolute inset-0 bg-emerald-400/20" />
          <div className="absolute inset-y-0 left-0 bg-emerald-400" style={{ width: Math.max(1, (cache.end - cache.start) * pps) }} />
        </div>
      )}
      {/* полоса маркеров и регионов; перетаскивание по ней задаёт цикл */}
      <div
        className="absolute inset-x-0 top-0 cursor-default border-b border-black/40 bg-[oklch(0.25_0.006_265)]"
        style={{ height: MARKER_BAR_H }}
        onPointerDown={onMarkerBarDown}
      >
        {timeSel && (
          <div
            className={loop ? 'absolute inset-y-0 bg-amber-400/70' : 'absolute inset-y-0 bg-foreground/25'}
            style={{ left: timeSel.start * pps, width: (timeSel.end - timeSel.start) * pps }}
          />
        )}
        {regions.map((r, i) => (
          <div key={r.id} className="pointer-events-none absolute inset-y-0" style={{ left: r.start * pps, width: (r.end - r.start) * pps }}>
            <div className="absolute inset-y-0 left-0 w-px" style={{ background: r.color ?? '#34d399' }} />
            <div className="absolute inset-y-0 right-0 w-px" style={{ background: r.color ?? '#34d399' }} />
            <span
              className="pointer-events-auto absolute top-0.5 left-0 cursor-pointer truncate rounded-r-sm px-1 text-[9px] leading-3 font-bold text-black"
              style={{ background: r.color ?? '#10b981', maxWidth: Math.max(14, (r.end - r.start) * pps) }}
              title="Двойной щелчок — имя и цвет"
              onPointerDown={(ev) => ev.stopPropagation()}
              onDoubleClick={() => useEditor.setState({ markerEdit: { kind: 'region', id: r.id } })}
            >
              {i + 1}
              {r.label && ` ${r.label}`}
            </span>
          </div>
        ))}
        {markers.map((m, i) => (
          <div key={m.id} className="pointer-events-none absolute inset-y-0" style={{ left: m.time * pps }}>
            <div className="absolute inset-y-0 w-px" style={{ background: m.color ?? '#fb923c' }} />
            <span
              className="pointer-events-auto absolute top-0.5 left-0 cursor-pointer rounded-r-sm px-1 text-[9px] leading-3 font-bold whitespace-nowrap text-black"
              style={{ background: m.color ?? '#fb923c' }}
              title="Двойной щелчок — имя и цвет"
              onPointerDown={(ev) => ev.stopPropagation()}
              onDoubleClick={() => useEditor.setState({ markerEdit: { kind: 'marker', id: m.id } })}
            >
              {i + 1}
              {m.label && ` ${m.label}`}
            </span>
          </div>
        ))}
      </div>
      <div className="absolute inset-x-0 bottom-0 cursor-col-resize" style={{ top: MARKER_BAR_H }} onPointerDown={onRulerDown}>
        {ticks}
      </div>
    </div>
  )
})
