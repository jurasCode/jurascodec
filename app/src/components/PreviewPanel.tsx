import { useEffect, useRef, useState } from 'react'
import { Activity, Camera, Grid3x3, Pause, Play, Repeat, Settings2, Snowflake, Square } from 'lucide-react'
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
    const id = setInterval(() => {
      const c = canvasRef.current
      if (c && (c.width !== res.w || c.height !== res.h)) setRes({ w: c.width, h: c.height })
    }, 500)
    return () => clearInterval(id)
  }, [res])

  // вписываем кадр проекта в доступную область с сохранением пропорций
  const k = Math.min(box.w / project.width, box.h / project.height) || 0
  const dispW = Math.floor(project.width * k)
  const dispH = Math.floor(project.height * k)

  // снимок кадра в полном разрешении проекта → PNG через диалог macOS
  const snapshot = async () => {
    const c = document.createElement('canvas')
    player.render(c, { size: { w: project.width, h: project.height } })
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
    if (!blob) return
    const name = `${project.name}-кадр-${timeToFrame(useEditor.getState().cursor, project.fps)}.png`
    const saved = await saveBlob(blob, name, 'png').catch((e) => (toast.error(String(e)), null))
    if (saved) toast.success('Кадр сохранён', { description: saved })
  }

  return (
    <div className="flex h-full flex-col bg-card">
      <div className="flex h-7 shrink-0 items-center gap-0.5 border-b px-1">
        <ToolBtn tip="Свойства проекта" cmd="project.props" onClick={() => commandById('project.props').run()}>
          <Settings2 />
        </ToolBtn>
        <ToolSep />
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
        <ToolBtn tip="Стоп-кадр: вставить текущий кадр на таймлайн" onClick={() => void insertFreezeFrame()}>
          <Snowflake />
        </ToolBtn>
        <ToolSep />
        <ToolBtn tip="Видеоскопы" active={scopes} onClick={() => setScopes(!scopes)}>
          <Activity />
        </ToolBtn>
      </div>

      <div ref={boxRef} className="relative min-h-0 flex-1 bg-neutral-950">
        <canvas
          ref={canvasRef}
          className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-black"
          style={{ width: dispW, height: dispH }}
        />
        {scopes && <ScopesPanel onClose={() => setScopes(false)} />}
      </div>

      <div className="flex h-7 shrink-0 items-center justify-center gap-0.5 border-t">
        <ToolBtn tip="Циклическое воспроизведение" cmd="play.loop" active={loop} onClick={() => useEditor.setState({ loop: !loop })}>
          <Repeat />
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
      </div>

      <div className="grid shrink-0 grid-cols-[auto_1fr_auto_auto] gap-x-2 border-t px-2 py-1 text-[10.5px] leading-4 text-muted-foreground">
        <span>Проект:</span>
        <span className="tabular text-foreground/80">
          {project.width}×{project.height}; {project.fps.toFixed(3).replace('.', ',')}p
        </span>
        <span>Кадр:</span>
        <FrameNumber />
        <span>Превью:</span>
        <span className="tabular text-foreground/80">
          {res.w}×{res.h}
        </span>
        <span>Экран:</span>
        <span className="tabular text-foreground/80">
          {dispW}×{dispH}
        </span>
      </div>
    </div>
  )
}

function FrameNumber() {
  const cursor = useEditor((s) => s.cursor)
  const fps = useEditor((s) => s.project.fps)
  return (
    <span className="tabular text-foreground/80" title={formatTimecode(cursor, fps)}>
      {timeToFrame(cursor, fps)}
    </span>
  )
}
