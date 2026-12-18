import { memo, useEffect, useRef } from 'react'
import { Crop, Layers, Sparkles, Type, Video } from 'lucide-react'
import { srcTime, useEditor } from '@/store/editor'
import { curve, type Fades } from '@/lib/fades'
import { cn } from '@/lib/utils'
import type { MediaItem, TLEvent, Track } from '@/store/types'

export const EDGE_PX = 6
export const FADE_HANDLE_PX = 10
export const EVENT_HEADER_H = 15

interface Props {
  e: TLEvent
  track: Track
  media: MediaItem | undefined
  pps: number
  selected: boolean
  fades: Fades
  viewLeft: number
  viewRight: number
}

/** Событие на таймлайне: заголовок, миниатюры/волна, кривые фейдов. */
export const EventView = memo(function EventView({ e, track, media, pps, selected, fades, viewLeft, viewRight }: Props) {
  const x = e.start * pps
  const w = Math.max(2, e.length * pps)
  const bodyH = track.height - EVENT_HEADER_H - 2
  const offline = media?.status === 'offline'
  const isVideo = e.kind === 'video'
  const base = isVideo ? track.color : '#3fae7a'

  return (
    <div
      data-event-id={e.id}
      className={cn(
        'group/ev absolute top-px bottom-px overflow-hidden rounded-[3px] border text-[10px]',
        selected ? 'border-white/90 ring-1 ring-white/60' : 'border-black/50',
        e.mute && 'opacity-45',
      )}
      style={{
        left: x,
        width: w,
        background: `color-mix(in oklch, ${base} ${selected ? 48 : 30}%, #15161a)`,
      }}
    >
      <div
        className="pointer-events-none flex items-center gap-1 truncate px-1.5 font-medium text-white/90"
        style={{
          height: EVENT_HEADER_H,
          background: `color-mix(in oklch, ${base} ${selected ? 80 : 58}%, #101114)`,
        }}
      >
        {e.gen?.type === 'text' && <Type className="size-2.5 shrink-0" />}
        {e.nestId && <Layers className="size-2.5 shrink-0 text-violet-300" />}
        {(e.takes?.length ?? 0) > 1 && (
          <span className="flex shrink-0 items-center gap-0.5 rounded-sm bg-sky-500/30 px-1 text-[9px] text-sky-100 tabular">
            <Video className="size-2.5" />
            {(e.takeIndex ?? 0) + 1}/{e.takes!.length}
          </span>
        )}
        {e.fx.length > 0 && w < 64 && <Sparkles className="size-2.5 shrink-0 text-amber-300" />}
        {e.reverse && <span className="shrink-0 rounded-sm bg-black/40 px-1 text-[9px] text-sky-200" title="Обратное воспроизведение">◀</span>}
        {!!e.speedEnv?.length && <span className="shrink-0 rounded-sm bg-black/40 px-1 text-[9px] text-sky-200" title="Кривая скорости">∿</span>}
        {(e.rate ?? 1) !== 1 && (
          <span className="shrink-0 rounded-sm bg-black/40 px-1 text-[9px] text-sky-200 tabular">×{(e.rate ?? 1).toFixed(2).replace(/\.?0+$/, '')}</span>
        )}
        <span className="truncate">{e.gen?.type === 'text' ? e.gen.text.split('\n')[0] || e.name : e.name}</span>
        {isVideo && w >= 64 && (
          <span className="pointer-events-auto ml-auto flex shrink-0 items-center gap-px">
            <EvBtn
              tip="Pan/Crop события"
              active={(e.panCrop?.length ?? 0) > 0}
              onClick={() => useEditor.setState({ motionTarget: { kind: 'event', id: e.id } })}
            >
              <Crop className="size-2.5" />
            </EvBtn>
            <EvBtn tip="Эффекты события" active={e.fx.length > 0} onClick={() => useEditor.setState({ fxTarget: e.id })}>
              <span className="text-[8px] leading-none font-bold">FX</span>
            </EvBtn>
          </span>
        )}
      </div>

      <div className={cn('pointer-events-none relative', offline && 'offline-hatch')} style={{ height: bodyH }}>
        {isVideo && media?.thumbs.length ? (
          <Thumbs e={e} media={media} pps={pps} h={bodyH} viewLeft={viewLeft} viewRight={viewRight} />
        ) : null}
        {isVideo && e.gen && <GenFill e={e} />}
        {!isVideo && media?.peaks && (
          <Waveform peaks={media.peaks} rate={media.peaksRate} e={e} pps={pps} h={bodyH} level={e.level * track.level} />
        )}
        {offline && <div className="absolute inset-0 flex items-center px-2 text-[10px] text-red-200">Медиа офлайн</div>}
      </div>

      <FadeOverlay fades={fades} pps={pps} w={w} h={track.height} />
      {(e.panCrop?.length ?? 0) > 1 &&
        e.panCrop!.map((k, i) => (
          <div
            key={i}
            className="pointer-events-none absolute bottom-0.5 size-2 -translate-x-1/2 rotate-45 border border-black/60 bg-amber-300"
            style={{ left: k.t * pps }}
          />
        ))}

      {/* ручки фейдов и обрезки — видны при наведении */}
      <div className="pointer-events-none absolute inset-y-0 left-0 w-[3px] bg-white/0 group-hover/ev:bg-white/30" />
      <div className="pointer-events-none absolute inset-y-0 right-0 w-[3px] bg-white/0 group-hover/ev:bg-white/30" />
      <div
        className="pointer-events-none absolute top-0 size-2 rounded-full border border-white/80 bg-white/0 opacity-0 group-hover/ev:opacity-100"
        style={{ left: Math.max(1, fades.fadeIn * pps - 4) }}
      />
      <div
        className="pointer-events-none absolute top-0 size-2 rounded-full border border-white/80 bg-white/0 opacity-0 group-hover/ev:opacity-100"
        style={{ right: Math.max(1, fades.fadeOut * pps - 4) }}
      />
    </div>
  )
})

function GenFill({ e }: { e: TLEvent }) {
  const g = e.gen!
  const bg =
    g.type === 'solid'
      ? g.color
      : g.type === 'gradient'
        ? `linear-gradient(90deg, ${g.color}, ${g.color2})`
        : g.type === 'checker'
          ? `repeating-conic-gradient(${g.color} 0 25%, ${g.color2} 0 50%) 0 0/12px 12px`
          : g.type === 'bars'
            ? 'linear-gradient(90deg,#c0c0c0 0 14%,#c0c000 0 28%,#00c0c0 0 43%,#00c000 0 57%,#c000c0 0 71%,#c00000 0 86%,#0000c0 0)'
            : undefined
  if (!bg) return null
  return <div className="absolute inset-0 opacity-70" style={{ background: bg }} />
}

function Thumbs({
  e,
  media,
  pps,
  h,
  viewLeft,
  viewRight,
}: {
  e: TLEvent
  media: MediaItem
  pps: number
  h: number
  viewLeft: number
  viewRight: number
}) {
  const aspect = media.width && media.height ? media.width / media.height : 16 / 9
  const tileW = Math.max(16, Math.round(h * aspect))
  const x0 = e.start * pps
  const total = e.length * pps
  // рисуем только видимые плитки
  const first = Math.max(0, Math.floor((viewLeft - x0) / tileW))
  const last = Math.min(Math.ceil(total / tileW), Math.ceil((viewRight - x0) / tileW))
  const tiles = []
  for (let i = first; i < last && i - first < 200; i++) {
    const t = srcTime(e, (i * tileW) / pps)
    let best = media.thumbs[0]
    for (const th of media.thumbs) if (Math.abs(th.t - t) < Math.abs(best.t - t)) best = th
    tiles.push(
      <img
        key={i}
        src={best.src}
        alt=""
        draggable={false}
        className="absolute top-0 object-cover opacity-90"
        style={{ left: i * tileW, width: tileW, height: h }}
      />,
    )
  }
  return <>{tiles}</>
}

function Waveform({
  peaks,
  rate,
  e,
  pps,
  h,
  level,
}: {
  peaks: Float32Array
  rate: number
  e: TLEvent
  pps: number
  h: number
  level: number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const w = Math.max(1, Math.round(e.length * pps))
  const cw = Math.min(w, 8192)
  const { offset, length, rate: speed, speedEnv, reverse } = e
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const dpr = Math.min(2, devicePixelRatio)
    c.width = cw * dpr
    c.height = Math.max(1, h * dpr)
    const ctx = c.getContext('2d')!
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, cw, h)
    ctx.fillStyle = 'rgba(190, 255, 215, 0.85)'
    const mid = h / 2
    const clip = { offset, length, rate: speed, speedEnv, reverse }
    const secPerPx = length / cw
    let prev = srcTime(clip, 0) * rate
    for (let x = 0; x < cw; x++) {
      const next = srcTime(clip, (x + 1) * secPerPx) * rate
      const a = Math.max(0, Math.floor(Math.min(prev, next)))
      const b = Math.max(a + 1, Math.floor(Math.max(prev, next)))
      prev = next
      let m = 0
      for (let i = a; i < b && i < peaks.length; i++) if (peaks[i] > m) m = peaks[i]
      const amp = Math.min(1, m * level) * (mid - 1)
      ctx.fillRect(x, mid - amp, 1, Math.max(1, amp * 2))
    }
    ctx.fillStyle = 'rgba(255,255,255,0.15)'
    ctx.fillRect(0, mid, cw, 1)
  }, [peaks, rate, offset, length, speed, speedEnv, reverse, cw, h, level])
  return <canvas ref={ref} className="absolute inset-0" style={{ width: w, height: h }} />
}

function FadeOverlay({ fades, pps, w, h }: { fades: Fades; pps: number; w: number; h: number }) {
  const fi = Math.min(w, fades.fadeIn * pps)
  const fo = Math.min(w, fades.fadeOut * pps)
  if (fi < 1 && fo < 1) return null
  // линия фейда по его кривой: x — время, y — уровень (вверху — полный)
  const line = (len: number, c: Fades['inCurve'], out: boolean) => {
    const pts: string[] = []
    for (let i = 0; i <= 16; i++) {
      const k = i / 16
      const x = out ? w - len + k * len : k * len
      const level = curve(out ? 1 - k : k, c)
      pts.push(`${x.toFixed(1)},${(h - level * h).toFixed(1)}`)
    }
    return pts
  }
  const inPts = fi >= 1 ? line(fi, fades.inCurve, false) : []
  const outPts = fo >= 1 ? line(fo, fades.outCurve, true) : []
  return (
    <svg className="pointer-events-none absolute inset-0" width={w} height={h}>
      {fi >= 1 && (
        <>
          <path d={`M0,0 L${inPts.join(' L')} L${fi},0 Z`} fill="rgba(0,0,0,0.45)" />
          <path d={`M${inPts.join(' L')}`} stroke="rgba(255,255,255,0.8)" fill="none" strokeWidth="1" />
        </>
      )}
      {fo >= 1 && (
        <>
          <path d={`M${w},0 L${w - fo},0 L${outPts.join(' L')} Z`} fill="rgba(0,0,0,0.45)" />
          <path d={`M${outPts.join(' L')}`} stroke="rgba(255,255,255,0.8)" fill="none" strokeWidth="1" />
        </>
      )}
    </svg>
  )
}

/** Кнопка на заголовке события (Pan/Crop, эффекты): не запускает перетаскивание события. */
function EvBtn({ tip, active, onClick, children }: { tip: string; active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      title={tip}
      onPointerDown={(ev) => ev.stopPropagation()}
      onDoubleClick={(ev) => ev.stopPropagation()}
      onClick={(ev) => {
        ev.stopPropagation()
        onClick()
      }}
      className={cn(
        'flex h-[11px] min-w-[13px] items-center justify-center rounded-[2px] border px-0.5',
        active ? 'border-amber-300/80 bg-amber-300/25 text-amber-200' : 'border-white/30 bg-black/30 text-white/75 hover:bg-white/20',
      )}
    >
      {children}
    </button>
  )
}
