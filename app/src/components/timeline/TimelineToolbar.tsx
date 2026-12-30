import {
  ArrowLeftRight, BetweenVerticalStart, Blend, ChevronDown, Columns2, Crosshair,
  Hand, Maximize, MoveHorizontal, PenLine, Scan, Scissors, Shuffle, TextCursor, Scaling, type LucideIcon,
  ChevronFirst,
  ChevronLast,
  Circle,
  Flag,
  Magnet,
  MousePointer2,
  Pause,
  Play,
  Repeat,
  Square,
  SquareDashed,
  StepBack,
  StepForward,
  Ungroup,
  WrapText,
  ZoomIn,
  ZoomOut,
  SkipBack,
} from 'lucide-react'
import { editTools, type EditTool } from '@/lib/editTools'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { ToolBtn, ToolSep } from '@/components/ToolBtn'
import { player } from '@/engine/player'
import { commandById } from '@/lib/hotkeys'
import { formatTimecode } from '@/lib/time'
import { useEditor, zoom, ZOOM_MIN, ZOOM_MAX } from '@/store/editor'
import { useVoice } from '@/lib/voice'

const run = (id: string) => () => commandById(id).run()

const icons:Record<EditTool,LucideIcon> = {
  normal:MousePointer2,select:SquareDashed,split:Scissors,time:TextCursor,
  slip:MoveHorizontal,slide:ArrowLeftRight,roll:Columns2,stretch:Scaling,
  shuffle:Shuffle,envelope:PenLine,zoom:ZoomIn,pan:Hand,
}
function ToolPicker(){
  const tool=useEditor(s=>s.editTool)
  const chosen=editTools.find(t=>t.id===tool)!
  const Icon=icons[tool]
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button className="jc-active-tool" aria-label="Инструмент монтажа" title={chosen.help+' · D / Shift+D · Esc для выхода'}>
        <Icon size={15}/><span>{chosen.label}</span><ChevronDown size={12}/>
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent side="top" align="start" className="w-[284px]">
      <DropdownMenuRadioGroup value={tool} onValueChange={v=>useEditor.setState({editTool:v as EditTool})}>
        {editTools.map(t=>{
          const Glyph=icons[t.id]
          return <DropdownMenuRadioItem key={t.id} value={t.id} className="gap-2 py-1.5">
            <Glyph/><span className="flex flex-col"><b className="text-[12px] font-medium">{t.label}</b>
            <small className="text-[10px] text-muted-foreground">{t.help}</small></span>
          </DropdownMenuRadioItem>
        })}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}
const scopes={tracks:'Затронутые дорожки',markers:'Также маркеры и регионы',all:'Все дорожки, маркеры и регионы'}
function RippleScope(){
  const scope=useEditor(s=>s.rippleScope)
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <button type="button" className="-ml-1 grid h-6 w-3.5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-white/10" title={'Автосдвиг · '+scopes[scope]} aria-label="Область автосдвига"><ChevronDown size={11}/></button>
    </DropdownMenuTrigger>
    <DropdownMenuContent side="top" align="start">
      <DropdownMenuRadioGroup value={scope} onValueChange={v=>useEditor.setState({rippleScope:v as keyof typeof scopes, autoRipple:true})}>
        {Object.entries(scopes).map(([v,label])=><DropdownMenuRadioItem value={v} key={v}>{label}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>
}
const rates=[-8,-4,-2,-1,-.75,-.5,-.25,0,.25,.5,.75,1,2,4,8]
const release=(ev:React.PointerEvent<HTMLInputElement>)=>ev.currentTarget.blur()

/** Нижняя панель таймлайна: транспорт, инструменты, режимы, индикаторы. */
export function TimelineToolbar() {
  const playing = useEditor((s) => s.playing)
  const rate = useEditor((s) => (s.playing ? s.playRate : 0))
  const loop = useEditor((s) => s.loop)
  const rec = useVoice((s) => s.rec)
  const level = useVoice((s) => s.level)
  const snap = useEditor((s) => s.snap)
  const crossfade = useEditor(s=>s.autoCrossfade)
  const pps = useEditor(s=>s.pxPerSec)
  const tool = useEditor(s=>s.editTool)
  const ripple = useEditor((s) => s.autoRipple)
  const ignoreGroup = useEditor((s) => s.ignoreGrouping)

  return (
    <div className="jc-tl-toolbar">
      <div className="jc-shuttle">
        <span>Скорость</span>
        <b className="font-tc">{rate.toFixed(2).replace('.',',')}×</b>
        <input type="range" min={0} max={rates.length-1} step={1} value={Math.max(0,rates.indexOf(rate))}
          aria-label="Скорость воспроизведения" aria-valuetext={rate+'×'} title="Скорость воспроизведения · Двойной щелчок для паузы"
          onChange={ev=>{const speed=rates[+ev.target.value];if(!speed)player.pause();else if(rate!==speed)player.setRate(speed)}}
          onDoubleClick={()=>player.pause()} onPointerUp={release}/>
      </div>
      <ToolSep />
      <ToolBtn tip={rec ? 'Остановить запись' : 'Запись голоса с микрофона'} cmd="play.record" active={rec} onClick={run('play.record')}>
        <Circle className={rec ? 'fill-red-500 text-red-500 animate-pulse' : 'text-red-400'} />
      </ToolBtn>
      {rec && (
        <div className="mx-1 h-2 w-16 overflow-hidden rounded bg-muted" title="Уровень микрофона">
          <div className={`h-full ${level > 0.9 ? 'bg-red-500' : level > 0.5 ? 'bg-yellow-400' : 'bg-green-500'}`} style={{ width: `${Math.min(100, Math.sqrt(level) * 100)}%` }} />
        </div>
      )}
      <ToolBtn tip="Цикл" cmd="play.loop" active={loop} onClick={run('play.loop')}>
        <Repeat />
      </ToolBtn>
      <ToolBtn tip="Воспроизвести с начала" cmd="play.fromStart" onClick={() => player.playFromStart()}>
        <SkipBack />
      </ToolBtn>
      <ToolBtn tip="Воспроизведение" cmd="play.toggle" active={playing} onClick={() => player.play()}>
        <Play />
      </ToolBtn>
      <ToolBtn tip="Пауза" cmd="play.pause" onClick={() => player.pause()}>
        <Pause />
      </ToolBtn>
      <ToolBtn tip="Стоп" cmd="play.stop" onClick={() => player.stop()}>
        <Square />
      </ToolBtn>
      <ToolBtn tip="В начало" cmd="cur.start" onClick={run('cur.start')}>
        <ChevronFirst />
      </ToolBtn>
      <ToolBtn tip="В конец" cmd="cur.end" onClick={run('cur.end')}>
        <ChevronLast />
      </ToolBtn>
      <ToolBtn tip="Предыдущий кадр" cmd="cur.prevFrame" onClick={run('cur.prevFrame')}>
        <StepBack />
      </ToolBtn>
      <ToolBtn tip="Следующий кадр" cmd="cur.nextFrame" onClick={run('cur.nextFrame')}>
        <StepForward />
      </ToolBtn>
      <ToolSep />
      <ToolPicker/>
      <ToolBtn tip="Лезвие" active={tool==='split'} onClick={()=>useEditor.setState({editTool:tool==='split'?'normal':'split'})}><Scissors/></ToolBtn>
      <ToolBtn tip="Привязка" cmd="tr.snap" active={snap} onClick={run('tr.snap')}>
        <Magnet />
      </ToolBtn>
      <ToolBtn tip="Автосдвиг (Auto Ripple)" cmd="tr.ripple" active={ripple} onClick={run('tr.ripple')}>
        <WrapText />
      </ToolBtn>
      <RippleScope/>
      <ToolBtn tip="Автоматические кроссфейды" cmd="tr.xfade" active={crossfade} onClick={run('tr.xfade')}><Blend/></ToolBtn>
      <ToolBtn tip="Игнорировать группировку" cmd="ev.ignoreGroup" active={ignoreGroup} onClick={run('ev.ignoreGroup')}>
        <Ungroup />
      </ToolBtn>
      <ToolSep />
      <ToolBtn tip="Вставить маркер" cmd="mk.marker" onClick={run('mk.marker')}>
        <Flag />
      </ToolBtn>
      <ToolBtn tip="Вставить регион (из выделения)" cmd="mk.region" onClick={run('mk.region')}>
        <BetweenVerticalStart />
      </ToolBtn>
      <div className="jc-zoom-tools ml-auto flex shrink-0 items-center gap-0.5">
        <ToolBtn tip="По размеру проекта" cmd="view.zoomOutBig" onClick={run('view.zoomOutBig')}><Maximize/></ToolBtn>
        <ToolBtn tip="Масштаб по выделению" cmd="view.fitRange" onClick={run('view.fitRange')}><Scan/></ToolBtn>
        <ToolBtn tip="Уменьшить масштаб" cmd="view.zoomOut" onClick={() => zoom(0.8)}>
          <ZoomOut />
        </ToolBtn>
        <input type="range" className="jc-zoom-range" min={Math.log(ZOOM_MIN)} max={Math.log(ZOOM_MAX)} step="any"
          value={Math.log(pps)} onChange={e=>useEditor.setState({pxPerSec:Math.exp(+e.target.value)})} onPointerUp={release}
          title={Math.round(pps)+' пикс./с'} aria-label="Масштаб времени"/>
        <ToolBtn tip="Увеличить масштаб" cmd="view.zoomIn" onClick={() => zoom(1.25)}>
          <ZoomIn />
        </ToolBtn>
        <ToolSep />
        <TimeReadout />
      </div>
    </div>
  )
}

function TimeReadout() {
  const cursor = useEditor((s) => s.cursor)
  const sel = useEditor((s) => s.timeSel)
  const fps = useEditor((s) => s.project.fps)
  return (
    <button className="jc-tl-readout font-tc" title={sel?'Выделение от '+formatTimecode(sel.start,fps)+' до '+formatTimecode(sel.end,fps):'Центрировать на курсоре'}
      onClick={()=>window.dispatchEvent(new CustomEvent(sel?'jc:zoom-selection':'jc:center'))}>
      {sel?<Scan size={13}/>:<Crosshair size={13}/>}{formatTimecode(sel?sel.end-sel.start:cursor,fps)}
    </button>
  )
}
