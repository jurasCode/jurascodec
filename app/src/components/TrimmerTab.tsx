import { useEffect, useRef, useState } from "react"
import { toast } from 'sonner'
import { BookmarkPlus, ArrowDownToLine, Pause, Play, Scissors } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ToolBtn, ToolSep } from '@/components/ToolBtn'
import { formatTimecode } from '@/lib/time'
import { player } from '@/engine/player'
import { placeMedia, saveSubclip, useEditor } from '@/store/editor'

/**
 * Окно Trimmer: просмотр исходника, выбор фрагмента (In/Out) и вставка на таймлайн.
 * Медиа открывается двойным щелчком в «Медиа проекта».
 */
export function TrimmerTab() {
  const id = useEditor((s) => s.trimmer?.mediaId ?? "")
  // новое медиа — новый экземпляр (позиция сбрасывается на точку входа)
  return <TrimmerView key={id} />
}

function TrimmerView() {
  const trim = useEditor((s) => s.trimmer)
  const media = useEditor((s) => s.media.find((m) => m.id === s.trimmer?.mediaId))
  const fps = useEditor((s) => s.project.fps)
  const ref = useRef<HTMLVideoElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState(() => trim?.in ?? 0)
  const [playing, setPlaying] = useState(false)


  useEffect(() => {
    const el = ref.current
    return () => { if (el) player.stopAudition(el) }
  }, [media?.url])

  if (!trim || !media?.url) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-center text-muted-foreground">
        Дважды щёлкните файл в «Медиа проекта», чтобы открыть его в Trimmer.
      </div>
    )
  }

  const dur = Number.isFinite(media.duration) ? media.duration : 5
  const setTrim = (p: Partial<NonNullable<typeof trim>>) => useEditor.setState({ trimmer: { ...trim, ...p } })
  const markIn = () => setTrim({ in: Math.max(0, Math.min(pos, trim.out - 1 / fps)) })
  const markOut = () => setTrim({ out: Math.min(dur, Math.max(pos, trim.in + 1 / fps)) })
  const seek = (t: number) => {
    const c = Math.max(0, Math.min(dur, t))
    setPos(c)
    if (ref.current) ref.current.currentTime = c
  }
  const add = () => {
    const s = useEditor.getState()
    if (ref.current) player.stopAudition(ref.current)
    placeMedia(media.id, s.cursor, s.selectedTrackId, media.kind === 'image' ? undefined : { in: trim.in, out: trim.out })
  }
  const onBar = (down: React.PointerEvent) => {
    const r = barRef.current!.getBoundingClientRect()
    const at = (x: number) => ((x - r.left) / r.width) * dur
    seek(at(down.clientX))
    const move = (e: PointerEvent) => seek(at(e.clientX))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div
      className="flex h-full flex-col"
      data-trimmer
      tabIndex={0}
      onKeyDown={(e) => {
        // клавиши Trimmer работают, когда окно в фокусе
        if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return
        const k = e.code
        if (k === 'KeyI') markIn()
        else if (k === 'KeyO') markOut()
        else if (k === 'KeyA') add()
        else return
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <div className="flex h-7 shrink-0 items-center gap-0.5 border-b px-1">
        <ToolBtn
          tip={playing ? 'Пауза' : 'Воспроизвести'}
          onClick={() => {
            const v = ref.current
            if (!v) return
            if (v.paused) player.auditionMedia(v)
            else player.stopAudition(v)
          }}
        >
          {playing ? <Pause /> : <Play />}
        </ToolBtn>
        <ToolSep />
        <ToolBtn tip="Точка входа (I)" onClick={markIn}>
          <span className="text-[10px] font-bold">I</span>
        </ToolBtn>
        <ToolBtn tip="Точка выхода (O)" onClick={markOut}>
          <span className="text-[10px] font-bold">O</span>
        </ToolBtn>
        <ToolBtn tip="Сбросить выделение" onClick={() => setTrim({ in: 0, out: dur })}>
          <Scissors />
        </ToolBtn>
        {media.kind!=='image' && <ToolBtn tip="Сохранить фрагмент в медиатеку" onClick={()=>{
          const r=saveSubclip()
          if(r)toast.success('Фрагмент сохранён · '+r.name)
        }}><BookmarkPlus/></ToolBtn>}
        <span className="ml-1 truncate text-[11px] text-muted-foreground">{media.name}</span>
        <Button size="xs" variant="secondary" className="ml-auto" onClick={add} title="Добавить фрагмент в позицию курсора (A)">
          <ArrowDownToLine /> На таймлайн
        </Button>
      </div>
      <div className="relative min-h-0 flex-1 bg-black">
        {media.kind === 'image' ? (
          <img src={media.url} alt="" className="h-full w-full object-contain" />
        ) : (
          <video
            ref={ref}
            src={media.url}
            className="h-full w-full object-contain"
            onTimeUpdate={(e) => setPos(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onLoadedMetadata={(e) => (e.currentTarget.currentTime = trim.in)}
          />
        )}
      </div>
      <div className="shrink-0 space-y-1 border-t px-2 py-1.5">
        <div ref={barRef} className="relative h-5 cursor-pointer rounded bg-muted" onPointerDown={onBar}>
          <div
            className="absolute inset-y-0 rounded bg-primary/35 ring-1 ring-primary"
            style={{ left: `${(trim.in / dur) * 100}%`, width: `${((trim.out - trim.in) / dur) * 100}%` }}
          />
          <div className="absolute inset-y-0 w-px bg-white" style={{ left: `${(pos / dur) * 100}%` }} />
        </div>
        <div className="font-tc flex flex-wrap justify-between gap-x-3 text-[10.5px] text-muted-foreground">
          <span>In {formatTimecode(trim.in, fps)}</span>
          <span className="text-sky-300">{formatTimecode(pos, fps)}</span>
          <span>Out {formatTimecode(trim.out, fps)}</span>
          <span className="text-foreground/80">Δ {formatTimecode(trim.out - trim.in, fps)}</span>
        </div>
      </div>
    </div>
  )
}
