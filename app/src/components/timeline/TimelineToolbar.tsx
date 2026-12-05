import {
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
import { ToolBtn, ToolSep } from '@/components/ToolBtn'
import { player } from '@/engine/player'
import { commandById } from '@/lib/hotkeys'
import { formatTimecode } from '@/lib/time'
import { useEditor, zoom } from '@/store/editor'
import { useVoice } from '@/lib/voice'

const run = (id: string) => () => commandById(id).run()

/** Нижняя панель таймлайна: транспорт, инструменты, режимы, индикаторы. */
export function TimelineToolbar() {
  const playing = useEditor((s) => s.playing)
  const rate = useEditor((s) => (s.playing ? s.playRate : 0))
  const loop = useEditor((s) => s.loop)
  const rec = useVoice((s) => s.rec)
  const level = useVoice((s) => s.level)
  const snap = useEditor((s) => s.snap)
  const ripple = useEditor((s) => s.autoRipple)
  const ignoreGroup = useEditor((s) => s.ignoreGrouping)

  return (
    <div className="flex h-8 shrink-0 items-center gap-0.5 border-t bg-card px-1.5">
      <div className="flex w-[228px] shrink-0 items-center gap-2 pr-2 text-[11px] text-muted-foreground">
        <span>Скорость:</span>
        <span className="tabular w-10 text-foreground/80">{rate.toFixed(2).replace('.', ',')}</span>
        <div className="relative h-1 flex-1 rounded bg-muted">
          <div
            className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary"
            style={{ left: `${50 + (Math.max(-8, Math.min(8, rate)) / 8) * 50}%` }}
          />
        </div>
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
      <ToolBtn tip="Обычный инструмент" active>
        <MousePointer2 />
      </ToolBtn>
      <ToolBtn tip="Привязка" cmd="tr.snap" active={snap} onClick={run('tr.snap')}>
        <Magnet />
      </ToolBtn>
      <ToolBtn tip="Автосдвиг (Auto Ripple)" cmd="tr.ripple" active={ripple} onClick={run('tr.ripple')}>
        <WrapText />
      </ToolBtn>
      <ToolBtn tip="Игнорировать группировку" cmd="ev.ignoreGroup" active={ignoreGroup} onClick={run('ev.ignoreGroup')}>
        <Ungroup />
      </ToolBtn>
      <ToolSep />
      <ToolBtn tip="Вставить маркер" cmd="mk.marker" onClick={run('mk.marker')}>
        <Flag />
      </ToolBtn>
      <ToolBtn tip="Вставить регион (из выделения)" cmd="mk.region" onClick={run('mk.region')}>
        <SquareDashed />
      </ToolBtn>
      <div className="ml-auto flex items-center gap-1">
        <ToolBtn tip="Уменьшить масштаб" cmd="view.zoomOut" onClick={() => zoom(0.8)}>
          <ZoomOut />
        </ToolBtn>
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
    <div className="font-tc flex gap-3 px-1 text-[11px]">
      <span className="text-sky-300" title="Позиция курсора">
        {formatTimecode(cursor, fps)}
      </span>
      {sel && (
        <>
          <span className="text-muted-foreground" title="Начало выделения">
            {formatTimecode(sel.start, fps)}
          </span>
          <span className="text-muted-foreground" title="Конец выделения">
            {formatTimecode(sel.end, fps)}
          </span>
          <span className="text-foreground/80" title="Длина выделения">
            {formatTimecode(sel.end - sel.start, fps)}
          </span>
        </>
      )}
    </div>
  )
}
