import { useEffect, useRef, useState } from 'react'
import { Activity, Maximize, Minimize, Camera, Grid3x3, Pause, Play, Repeat, Settings2, Snowflake, Square } from 'lucide-react'
import { ScopesPanel } from '@/components/Scopes'
import { insertFreezeFrame } from '@/lib/freeze'
import { toast } from 'sonner'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToolBtn, ToolSep } from '@/components/ToolBtn'
import { player } from '@/engine/player'
import { saveBlob } from '@/lib/saveFile'
import { commandById } from '@/lib/hotkeys'
import { formatTimecode, timeToFrame } from '@/lib/time'
import { useEditor } from '@/store/editor'
import type { PreviewQuality, PreviewSize } from '@/store/types'

const QUALITY: Record<PreviewQuality, string> = { draft: 'Черновик', preview: 'Предпросмотр', good: 'Хорошее', best: 'Лучшее' }
const SIZE: Record<PreviewSize, string> = { auto: 'Авто', full: 'Полный', half: '1/2', quarter: '1/4' }

export function PreviewPanel() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const project = useEditor((s) => s.project)
  const quality = useEditor((s) => s.previewQuality)
  const size = useEditor((s) => s.previewSize)
  const overlays = useEditor((s) => s.overlays)
  const playing = useEditor((s) => s.playing)
  const loop = useEditor((s) => s.loop)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const [res, setRes] = useState({ w: 0, h: 0 })
  const [scopes, setScopes] = useState(false)
  const [expanded,setExpanded] = useState(false)
  useEffect(()=>{
    const toggle=()=>setExpanded(v=>!v)
    window.addEventListener('jc:expand-preview',toggle)
    return ()=>window.removeEventListener('jc:expand-preview',toggle)
  },[])

  useEffect(() => {
    player.attach(canvasRef.current)
    return () => player.attach(null)
  }, [])

  useEffect(() => {
    const el = boxRef.current!
    const ro = new ResizeObserver(() => {
      setBox({ w: el.clientWidth, h: el.clientHeight })
      player.requestRender()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const c=canvasRef.current!
    const update=()=>setRes(prev=>prev.w===c.width&&prev.h===c.height ? prev : {w:c.width,h:c.height})
    const observer=new MutationObserver(update)
    observer.observe(c,{attributes:true,attributeFilter:['width','height']})
    update()
    return ()=>observer.disconnect()
  },[])

  // вписываем кадр проекта в доступную область с сохранением пропорций
  const k = Math.min(box.w / project.width, box.h / project.height) || 0
  const dispW = Math.floor(project.width * k)
  const dispH = Math.floor(project.height * k)

  // снимок кадра в полном разрешении проекта → PNG через диалог macOS
  const snapshot = async () => {
    const state=useEditor.getState()
    try {
      const {renderStill}=await import('@/engine/export')
      const blob=await renderStill(state)
      const name=state.project.name+'-кадр-'+timeToFrame(state.cursor,state.project.fps)+'.png'
      const saved=await saveBlob(blob,name,'png')
      if(saved)toast.success('Кадр сохранён',{description:saved})
    } catch (e) {
      toast.error('Не удалось сохранить кадр',{description:e instanceof Error?e.message:String(e)})
    }
  }

  return (
    <div className="jc-preview flex h-full flex-col bg-[#1d2025]" data-expanded={expanded||undefined}>
      <div className="jc-strip flex h-9 shrink-0 items-center gap-0.5 border-b px-1.5">
        <ToolBtn className="jc-monitor-small" tip="Свойства проекта" cmd="project.props" onClick={() => commandById('project.props').run()}>
          <Settings2 />
        </ToolBtn>
        <div className="jc-monitor-small"><ToolSep /></div>
        <Select
          value={`${quality}:${size}`}
          onValueChange={(v) => {
            const [q, s] = v.split(':') as [PreviewQuality, PreviewSize]
            useEditor.setState({ previewQuality: q, previewSize: s })
          }}
        >
          <SelectTrigger size="sm" className="h-5 w-auto gap-1 border-0 bg-transparent px-1.5 text-[11px] shadow-none dark:bg-transparent">
            <SelectValue>
              {QUALITY[quality]} ({SIZE[size]})
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(QUALITY) as PreviewQuality[]).map((q, i) => (
              <SelectGroup key={q}>
                {i > 0 && <SelectSeparator />}
                <SelectLabel>{QUALITY[q]}</SelectLabel>
                {(Object.keys(SIZE) as PreviewSize[]).map((s) => (
                  <SelectItem key={s} value={`${q}:${s}`} className="text-xs">
                    {QUALITY[q]} ({SIZE[s]})
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
          </SelectContent>
        </Select>
        <ToolSep />
        <ToolBtn tip="Сетка и безопасные зоны" active={overlays} onClick={() => useEditor.setState({ overlays: !overlays })}>
          <Grid3x3 />
        </ToolBtn>
        <ToolBtn tip="Сохранить кадр как PNG…" onClick={snapshot}>
          <Camera />
        </ToolBtn>
        <ToolBtn className="jc-monitor-small" tip="Стоп-кадр: вставить текущий кадр на таймлайн" onClick={() => void insertFreezeFrame()}>
          <Snowflake />
        </ToolBtn>
        <ToolBtn tip="Видеоскопы" active={scopes} onClick={() => setScopes(!scopes)}>
          <Activity />
        </ToolBtn>
        <div className="flex-1"/>
        <ToolBtn cmd="win.expand" tip={expanded?'Вернуть панели':'Развернуть предпросмотр'} active={expanded} onClick={()=>setExpanded(!expanded)}>
          {expanded?<Minimize/>:<Maximize/>}
        </ToolBtn>
      </div>

      <div ref={boxRef} className="relative min-h-0 flex-1 bg-neutral-950">
        <canvas
          ref={canvasRef}
          onDoubleClick={()=>setExpanded(!expanded)}
          title="Двойной щелчок — развернуть или свернуть просмотр"
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-black"
          style={{ width: dispW, height: dispH }}
        />
        {scopes && <ScopesPanel onClose={() => setScopes(false)} />}
      </div>

      <div className="jc-strip flex h-9 shrink-0 items-center justify-center gap-0.5 border-t px-2">
        <FrameNumber />
        <ToolBtn tip="Циклическое воспроизведение" cmd="play.loop" active={loop} onClick={() => useEditor.setState({ loop: !loop })}>
          <Repeat />
        </ToolBtn>
        <ToolBtn tip={playing?"Пауза":"Воспроизведение"} cmd="play.toggle" active={playing} onClick={() => player.togglePause()}>
          {playing?<Pause fill="currentColor"/>:<Play fill="currentColor"/>}
        </ToolBtn>
        <ToolBtn tip="Стоп" cmd="play.stop" onClick={() => player.stop()}>
          <Square />
        </ToolBtn>
        <div className="min-w-0 flex-1 truncate text-right text-[11px] tabular text-slate-400" title={'Предпросмотр '+res.w+'×'+res.h+' · Экран '+dispW+'×'+dispH}>
          <span className="jc-monitor-detail">{project.width}×</span>{project.height}p <span className="jc-monitor-detail">· </span>{Number(project.fps.toFixed(3)).toLocaleString('ru-RU')}<span className="jc-monitor-detail"> кадр/с</span>
        </div>
      </div>
    </div>
  )
}

function FrameNumber() {
  const cursor = useEditor((s) => s.cursor)
  const fps = useEditor((s) => s.project.fps)
  return (
    <div className="flex min-w-0 flex-1 items-baseline gap-2">
      <span className="font-tc text-[12px] text-sky-200" title={'Кадр '+timeToFrame(cursor,fps)}>{formatTimecode(cursor,fps)}</span>
      <span className="jc-monitor-detail truncate text-[10px] tabular text-slate-400">№ {timeToFrame(cursor,fps)}</span>
    </div>
  )
}
