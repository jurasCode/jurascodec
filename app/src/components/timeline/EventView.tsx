import { frameTime, loadThumbnails, thumbnailKey, type Thumbnail } from '@/engine/thumbnails'
import { memo, useLayoutEffect, useRef, useEffect, useState } from 'react'
import { FxLane } from '@/components/FxLane'
import { fxLabel } from '@/lib/dnd'
import { Blend, Crop, Diamond, Ellipsis, Gauge, Layers, Link2, Rewind, Type, VolumeX } from 'lucide-react'
import { srcTime, updateEvents, useEditor } from '@/store/editor'
import { fadePath, type Fades } from '@/lib/fades'
import { formatTimecode } from '@/lib/time'
import { changeControl, clamp, handlePositions, HEADER_H, levelPosition, levelText, nearestThumb, nudgeControl, type ControlMode } from '@/lib/eventControls'
import type { MediaItem, TLEvent, Track } from '@/store/types'
import './timeline.css'

export const EDGE_PX = 6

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

export const EventView = memo(function EventView({ e, track, media, pps, selected, fades, viewLeft, viewRight }: Props) {
  const x = e.start * pps
  const w = Math.max(2, e.length * pps)
  const header = HEADER_H(track.height)
  const [fxId,showLane]=useState<string|null>(null)
  const lane=track.height>=72&&w>=136?e.fx.find(f=>f.id===fxId):undefined
  const h = Math.max(1, track.height - header - 4 - (lane?24:0))
  const offline = e.mediaId && (!media || media.status === 'offline' || media.status === 'error')
  const video = e.kind === 'video'
  const color = offline ? '#ee5757' : track.color
  const visible = Math.max(0, Math.min(w, viewRight - x, fades.to ? (fades.to.start - e.start) * pps : w))
  const left = clamp(viewLeft - x, 0, visible)
  const span = visible - left
  const label = e.gen?.type === 'text' ? e.gen.text.split('\n')[0] || e.name : e.name
  const [a,b] = handlePositions(w, fades.fadeIn * pps, fades.fadeOut * pps)
  const levelY = 4 + (1 - levelPosition(e.level, !video)) * (h - 8)
  const fps = useEditor(s => s.project.fps)
  const hit = (mode: ControlMode, pos: number, top: number, value: number, title: string) => {
    const isLevel = mode === 'level'
    const text = isLevel ? levelText(value, !video) : formatTimecode(value, fps)
    const reset = () => updateEvents([e.id], x => changeControl(x, mode, 0, true), 'Сброс · ' + title)
    return (
      <button
        type="button" role="slider" data-edit-mode={mode}
        aria-label={title} aria-valuetext={text} aria-valuenow={value}
        aria-orientation={isLevel ? 'vertical' : 'horizontal'}
        aria-valuemin={0} aria-valuemax={isLevel ? video ? 1 : 8 : e.length}
        title={title + ' · ' + text + '\n' + (isLevel ? 'Потяните вверх или вниз' : 'Потяните по горизонтали · Форма кривой по правому щелчку или Enter') + ' · Двойной щелчок для сброса'}
        className={isLevel ? 'jc-level-handle' : 'jc-fade-handle'}
        data-set={!isLevel && value > 0 ? '' : undefined}
        style={{ left: pos, top: top + header }}
        onDoubleClick={ev => { ev.stopPropagation(); reset() }}
        onKeyDown={ev => {
          if (ev.key === 'Tab' || ev.key === 'Escape') return
          ev.stopPropagation()
          ev.preventDefault()
          if (ev.key === 'Home' || ev.key === '0') return reset()
          if (!isLevel && (ev.key==='Enter'||ev.key===' '||ev.key==='ContextMenu')) {
            const rect=ev.currentTarget.getBoundingClientRect()
            ev.currentTarget.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,button:2,clientX:rect.left,clientY:rect.bottom}))
            return
          }
          const horizontal=mode==='fade-out' ? -1 : 1
          const sign = ev.key==='ArrowUp'?1 : ev.key==='ArrowDown'?-1 : ev.key==='ArrowRight'?horizontal : ev.key==='ArrowLeft'?-horizontal:0
          if (sign) updateEvents([e.id], x => nudgeControl(x, mode, value, sign * (ev.shiftKey ? 10 : 1), fps), title)
        }}>
        {isLevel ? <span /> : <span><svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 13.5 C3 13.5 4 4 12 3 L13 3 L13 13.5Z" fill="currentColor" opacity=".22"/>
          <path d="M2 13 C4 13 4 3 12 3" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8"/>
          <rect x="10" y="1" width="5" height="5" rx="1" fill="currentColor"/>
        </svg></span>}
      </button>
    )
  }
  return (
    <div data-event-id={e.id} data-selected={selected || undefined} data-muted={e.mute || undefined}
      className="jc-clip" style={{ left: x, width: w, '--clip': color } as React.CSSProperties}>
      <div className="jc-clip-head" style={{ height: header }}>
        {span >= 26 && <div className="jc-clip-caption" style={{ left, width: span }}>
          {e.adjustment && <Blend size={12}/>}
          {e.mute && <VolumeX size={12} />}
          {span > 56 && e.gen?.type === 'text' && <Type size={12} />}
          {span > 56 && e.nestId && <Layers size={12} />}
          {span > 90 && e.groupId && <Link2 size={12} />}
          {e.kind==='audio'&&!!e.pitch&&span>78&&<span className="font-tc text-[10px] text-sky-100" title="Высота звука, полутоны">{e.pitch>0?'+':''}{Number(e.pitch.toFixed(2))} st</span>}
          {e.reverse && span > 78 && <Rewind size={11} />}
          {!!e.speedEnv?.length && span > 86 && <Gauge size={12} />}
          {(e.takes?.length ?? 0) > 1 && span > 90 && <b>{(e.takeIndex ?? 0)+1}/{e.takes!.length}</b>}
          {(e.rate ?? 1) !== 1 && span > 115 && <b>×{Number(e.rate!.toFixed(2))}</b>}
          <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
          {lane&&span>=198&&<select className="max-w-[42%] truncate rounded bg-black/40 px-1 text-[10px] text-sky-100" aria-label="Эффект на шкале"
            value={lane.id} onPointerDown={ev=>ev.stopPropagation()} onDoubleClick={ev=>ev.stopPropagation()}
            onChange={ev=>showLane(ev.target.value)}>
            {e.fx.map((f,i)=><option key={f.id} value={f.id}>{i+1} · {fxLabel(f.type)}</option>)}
          </select>}
          {video&&!!e.fx.length&&track.height>=72&&(span>=136||lane&&span>=64)&&
            <EvBtn tip={lane?'Скрыть ключевые кадры':'Ключевые кадры эффекта'} active={!!lane}
              onClick={()=>showLane(lane?null:(e.fx.find(f=>f.keys?.length)??e.fx[0]).id)}><Diamond size={12} fill={lane?'currentColor':'none'}/></EvBtn>}
          {video && span >= 112 && <EvBtn tip="Панорамирование и обрезка" active={!!e.panCrop?.length}
            onClick={() => useEditor.setState({ motionTarget:{ kind:'event',id:e.id } })}><Crop size={12} /></EvBtn>}
          {video && span >= 76 && <EvBtn tip="Эффекты события" active={!!e.fx.length}
            onClick={() => useEditor.setState({ fxTarget:e.id })}>FX</EvBtn>}
          {span >= (video ? 150 : 78) && <EvBtn tip="Свойства события · F2"
            onClick={() => useEditor.setState({ eventPropsId:e.id })}><Ellipsis size={15} /></EvBtn>}
        </div>}
      </div>
      <div className="jc-clip-body" style={{ height: h }}>
        {!offline && video && !!media?.thumbs.length && <Thumbs e={e} media={media} pps={pps} h={h} viewLeft={viewLeft} viewRight={viewRight} />}
        {e.adjustment && <div className="jc-adjustment">
          {span>85&&h>=32&&<span className="absolute truncate px-3" style={{left,width:span}}>
            {e.fx.filter(f=>!f.bypass).map(f=>fxLabel(f.type)).join('  ·  ')||'Добавьте эффект через FX'}
          </span>}
        </div>}
        {e.gen && <GenFill e={e} />}
        {!video && !offline && media?.peaks && <Waveform peaks={media.peaks} rate={media.peaksRate}
          e={e} pps={pps} h={h} level={e.level * track.level} color={color} viewLeft={viewLeft} viewRight={viewRight}/>}
        {offline && <div className="offline-hatch absolute inset-0 flex items-center px-2 text-[10px] text-red-100">Нет файла</div>}
        <FadeOverlay fades={fades} audio={!video} pps={pps} w={w} h={h} fps={fps}/>
        {h >= 24 && span > 66 && <span className="jc-level-line" data-changed={e.level !== 1 || undefined} style={{ top: levelY }}/>}
        {(e.panCrop?.length ?? 0) > 1 && e.panCrop!.map((k,i) => (
          <span key={i} className="absolute bottom-1 size-2 -translate-x-1/2 rotate-45 border border-black/60 bg-amber-300" style={{ left: k.t * pps }}/>
        ))}
      </div>
      {lane&&<FxLane key={lane.id} e={e} f={lane}/>}
      {h >= 16 && w >= 40 && <>
        {hit('fade-in', a, 9, fades.fadeIn, 'Фейд на входе')}
        {hit('fade-out', b, 9, fades.fadeOut, 'Фейд на выходе')}
      </>}
      {h >= 24 && span > 66 && hit('level', left + span/2, levelY, e.level, video ? 'Непрозрачность' : 'Громкость')}
    </div>
  )
})

function EvBtn({ tip, active, onClick, children }: { tip:string; active?:boolean; onClick:()=>void; children:React.ReactNode }) {
  return <button type="button" aria-label={tip} title={tip} data-active={active || undefined}
    onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}
    onClick={e => { e.stopPropagation(); onClick() }}>{children}</button>
}

function GenFill({ e }: { e: TLEvent }) {
  const g = e.gen!
  if (g.type === 'text') return <div className="jc-title-sample"><span style={{ fontSize: 'min(16px, 42cqh)', color:g.color }}>{g.text.split('\n')[0]}</span></div>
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
  const tileW = Math.max(16, Math.round(h * Math.min(aspect, 3)))
  const x0 = e.start * pps
  const total = e.length * pps
  // рисуем только видимые плитки
  const first = Math.max(0, Math.floor((viewLeft - x0) / tileW))
  const last = Math.min(Math.ceil(total / tileW), Math.ceil((viewRight - x0) / tileW))
  const times:number[]=[]
  for(let i=first;i<last && i-first<200;i++){
    times.push(frameTime(srcTime(e,i*tileW/pps),media.duration))
  }
  const [detail,setDetail]=useState<{source:Thumbnail[];frames:Map<number,string>}|null>(null)
  const playing=useEditor(s=>s.playing)
  const path=media.kind==='video'?media.path:null
  const source=media.thumbs
  const wanted=times.filter(t=>Math.abs(nearestThumb(source,t).t-t)>1/120).join(',')
  const sourceId=thumbnailKey(media)
  useEffect(()=>{
    if(playing||!path||!wanted)return
    return loadThumbnails(sourceId,path,wanted.split(',').map(Number),frames=>{
      if(frames.length)setDetail({source,frames:new Map(frames.map(f=>[f.t,f.src]))})
    })
  },[playing,source,sourceId,path,wanted])
  const tiles = []
  for (const [j,t] of times.entries()) {
    const i=first+j
    const exact=detail?.source===source && detail.frames.get(t)
    const best = nearestThumb(source, t)
    tiles.push(
      <img
        key={i}
        src={exact||best.src}
        alt=""
        draggable={false}
        className="absolute top-0 max-w-none object-cover"
        style={{ left: i * tileW, width: tileW, height: h }}
      />,
    )
  }
  return <>{tiles}</>
}

function Waveform({ peaks, rate, e, pps, h, level, color, viewLeft, viewRight }: {
  peaks:Float32Array; rate:number; e:TLEvent; pps:number; h:number; level:number; color:string; viewLeft:number; viewRight:number
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  // Плитки по 256 пикселей. Плавная прокрутка внутри плитки обходится без перерисовки холста.
  const x = e.start * pps
  const left = Math.max(0, Math.floor((viewLeft - x) / 256) * 256)
  const right = Math.min(Math.ceil(e.length * pps), Math.ceil((viewRight - x) / 256) * 256)
  const w = right - left
  const { offset, length, rate: speed, speedEnv, reverse } = e
  useLayoutEffect(() => {
    const canvas = ref.current
    if (!canvas || w <= 0) return
    const dpr = Math.min(2, devicePixelRatio)
    canvas.width = Math.ceil(w * dpr)
    canvas.height = Math.ceil(h * dpr)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const clip = { offset, length, rate: speed, speedEnv, reverse }
    const mid = Math.floor(canvas.height / 2)
    const fill = getComputedStyle(canvas).color
    let prev = srcTime(clip, left / pps) * rate
    for (let x = 0; x < canvas.width; x++) {
      const next = srcTime(clip, (left + (x + 1)/dpr) / pps) * rate
      const a = Math.max(0, Math.floor(Math.min(prev, next)))
      const b = Math.min(peaks.length, Math.max(a + 1, Math.ceil(Math.max(prev, next))))
      prev = next
      let m = 0
      for (let i = a; i < b; i++) m = Math.max(m, peaks[i])
      const amp = Math.round(Math.min(1, m * level) * (mid - 1))
      ctx.fillStyle = m * level > 1 ? '#ff8b79' : fill
      ctx.fillRect(x, mid - amp, 1, Math.max(1, amp * 2))
    }
    ctx.fillStyle = 'rgba(0,0,0,.2)'
    ctx.fillRect(0, mid, canvas.width, 1)
  }, [peaks, rate, offset, length, speed, speedEnv, reverse, w, h, level, left, pps, color])
  return w > 0 ? <canvas ref={ref} className="absolute top-0" style={{ left, width:w, height:h, color:'color-mix(in srgb, var(--clip) 52%, white)' }}/> : null
}

function FadeOverlay({ fades, audio, pps, w, h, fps }: { fades:Fades; audio:boolean; pps:number; w:number; h:number; fps:number }) {
  const fi = Math.min(w, fades.fadeIn * pps)
  const fo = Math.min(w, fades.fadeOut * pps)
  if (fi < 1 && fo < 1) return null
  const graph = (len:number, c:Fades['inCurve'], out:boolean, other = false) => {
    const start = out && !other ? w - len : 0
    const d=fadePath(c,audio,out,start,len,h)
    return <g>
      {!other && !(fades.from && !out) && <path d={d + ' L' + (start + len) + ',0 L' + start + ',0 Z'} fill="#060911" fillOpacity=".53"/>}
      <path d={d} stroke="black" strokeOpacity=".64" fill="none" strokeWidth="2.75"/>
      <path d={d} stroke={other ? '#ffd982' : '#f9fcff'} fill="none" strokeWidth="1.25"/>
    </g>
  }
  return <>
    <svg className="absolute inset-0" width={w} height={h}>
      {fades.from && fi >= 1 && <>
        <rect width={fi} height={h} fill="#071127" opacity=".48"/>
        {graph(fi, fades.from.fadeOutCurve ?? 'linear', true, true)}
      </>}
      {fi >= 1 && graph(fi, fades.inCurve, false)}
      {fo >= 1 && graph(fo, fades.outCurve, true)}
    </svg>
    {fades.from && fi >= 50 && h > 29 && <span className="jc-overlap font-tc" style={{ left:fi/2 }}>
      {formatTimecode(fades.fadeIn, fps).slice(fi > 94 ? 0 : fi > 67 ? 3 : 6)}
    </span>}
  </>
}
