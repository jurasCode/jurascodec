import { memo, useState } from 'react'
import { AudioLines, Film } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuCheckboxItem,
} from '@/components/ui/context-menu'
import { commandById, shortcutOf } from "@/lib/hotkeys"
import { BLEND_MODES } from '@/lib/blend'
import { cn } from '@/lib/utils'
import {
  beginGesture,
  deleteTrack,
  endGesture,
  insertTrack,
  updateTrack,
  useEditor,
} from '@/store/editor'
import type { Track } from '@/store/types'

export const HEADER_W = 236

const TRACK_SWATCHES = ['#6b8afd', '#3fae7a', '#e0a33c', '#d4576b', '#9b6bdf', '#3bb8c4', '#c27c4e', '#8a8f98']

const fmtDb = (g: number) => (g <= 0.0001 ? '-Inf' : (20 * Math.log10(g)).toFixed(1)) + ' dB'
const fmtPan = (p: number) => (Math.abs(p) < 0.005 ? 'Центр' : p < 0 ? `${Math.round(-p * 100)}% Л` : `${Math.round(p * 100)}% П`)

function FlagBtn({ on, label, title, onClick, tone }: { on: boolean; label: string; title: string; onClick: () => void; tone: string }) {
  return (
    <button
      title={title}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className={cn(
        'h-4 w-5 rounded-[3px] border text-[9px] font-bold leading-none',
        on ? tone : 'border-white/10 bg-white/5 text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
    </button>
  )
}

const NO_BUSES: import('@/store/types').Bus[] = []

export const TrackHeader = memo(function TrackHeader({ track, index }: { track: Track; index: number }) {
  const selected = useEditor((s) => s.selectedTrackId === track.id)
  const buses = useEditor((s) => s.doc.buses ?? NO_BUSES)
  const [editing, setEditing] = useState(false)
  const isVideo = track.kind === 'video'
  const Icon = isVideo ? Film : AudioLines

  const startResize = (e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    const y0 = e.clientY
    const h0 = track.height
    beginGesture()
    const move = (ev: PointerEvent) =>
      updateTrack(track.id, { height: Math.min(260, Math.max(36, h0 + ev.clientY - y0)) })
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      endGesture('Высота дорожки')
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          onPointerDown={() => useEditor.setState({ selectedTrackId: track.id, focusedArea: 'tracklist' })}
          className={cn(
            'sticky left-0 z-10 flex shrink-0 border-r border-b border-black/40',
            selected ? 'bg-[oklch(0.3_0.02_260)]' : 'bg-[oklch(0.235_0.006_265)]',
          )}
          style={{ width: HEADER_W, height: track.height }}
        >
          <div
            className="flex w-6 shrink-0 flex-col items-center gap-1 pt-1 text-[10px] font-bold text-black/80"
            style={{ background: track.color }}
          >
            <span>{index + 1}</span>
            <Icon className="size-3" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1 px-1.5 pt-1">
            <div className="flex items-center gap-1">
              {editing ? (
                <input
                  autoFocus
                  defaultValue={track.name}
                  className="h-4 min-w-0 flex-1 rounded-sm border border-primary bg-background px-1 text-[11px] outline-none"
                  onBlur={(e) => {
                    updateTrack(track.id, { name: e.target.value }, 'Переименование дорожки')
                    setEditing(false)
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur()
                  }}
                />
              ) : (
                <span
                  className="min-w-0 flex-1 truncate text-[11px] text-foreground/85"
                  onDoubleClick={() => setEditing(true)}
                  title="Двойной щелчок — переименовать"
                >
                  {track.name || (isVideo ? 'Видео' : 'Аудио')}
                </span>
              )}
              {isVideo && (
                <FlagBtn
                  on={!!track.motion && (track.motion.x !== 0 || track.motion.y !== 0 || track.motion.scale !== 1 || track.motion.rotation !== 0)}
                  label="⤧"
                  title="Движение дорожки (Track Motion)"
                  tone="border-violet-400 bg-violet-400/80 text-black"
                  onClick={() => useEditor.setState({ motionTarget: { kind: "track", id: track.id } })}
                />
              )}
              {!isVideo && (
                <FlagBtn
                  on={!!track.afx?.some((f) => !f.bypass)}
                  label="FX"
                  title="Аудиоэффекты дорожки: эквалайзер, компрессор, шумовой гейт…"
                  tone="border-emerald-400 bg-emerald-400/80 text-black"
                  onClick={() => useEditor.setState({ afxTarget: track.id })}
                />
              )}
              <FlagBtn
                on={track.mute}
                label="M"
                title={`Заглушить (${shortcutOf('tr.mute')})`}
                tone="border-amber-500 bg-amber-500/80 text-black"
                onClick={() => updateTrack(track.id, { mute: !track.mute }, 'Заглушить дорожку')}
              />
              <FlagBtn
                on={track.solo}
                label="S"
                title={`Соло (${shortcutOf('tr.solo')})`}
                tone="border-sky-400 bg-sky-400/80 text-black"
                onClick={() => updateTrack(track.id, { solo: !track.solo }, 'Соло дорожки')}
              />
            </div>
            {track.height >= 44 && (
              <Param
                label={isVideo ? 'Уровень' : 'Громк.'}
                display={isVideo ? `${Math.round(track.level * 100)}%` : fmtDb(track.level)}
                min={0}
                max={isVideo ? 1 : 2}
                value={track.level}
                reset={1}
                onChange={(v) => updateTrack(track.id, { level: v })}
              />
            )}
            {!isVideo && track.height >= 60 && (
              <Param
                label="Панор."
                display={fmtPan(track.pan)}
                min={-1}
                max={1}
                value={track.pan}
                reset={0}
                onChange={(v) => updateTrack(track.id, { pan: v })}
              />
            )}
          </div>
          <div
            className="absolute inset-x-0 -bottom-0.5 h-1.5 cursor-row-resize"
            onPointerDown={startResize}
            title="Высота дорожки"
          />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => insertTrack('video')}>
          Вставить видеодорожку<ContextMenuShortcut>{shortcutOf('tr.video')}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => insertTrack('audio')}>
          Вставить аудиодорожку<ContextMenuShortcut>{shortcutOf('tr.audio')}</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => commandById("env.level").run()}>
          {isVideo ? "Огибающая уровня" : "Огибающая громкости"}<ContextMenuShortcut>{shortcutOf("env.level")}</ContextMenuShortcut>
        </ContextMenuItem>
        {!isVideo && (
          <ContextMenuItem onSelect={() => commandById("env.pan").run()}>
            Огибающая панорамы<ContextMenuShortcut>{shortcutOf("env.pan")}</ContextMenuShortcut>
          </ContextMenuItem>
        )}
        {isVideo && (
          <ContextMenuItem onSelect={() => useEditor.setState({ motionTarget: { kind: "track", id: track.id } })}>
            Движение дорожки (Track Motion)…
          </ContextMenuItem>
        )}
        {isVideo && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>Режим наложения: {BLEND_MODES.find((b) => b.id === (track.blend ?? 'normal'))?.label}</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {BLEND_MODES.map((b) => (
                <ContextMenuCheckboxItem
                  key={b.id}
                  checked={(track.blend ?? 'normal') === b.id}
                  onCheckedChange={() => updateTrack(track.id, { blend: b.id }, `Наложение: ${b.label.toLowerCase()}`)}
                >
                  {b.label}
                </ContextMenuCheckboxItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        {!isVideo && (
          <ContextMenuItem onSelect={() => useEditor.setState({ afxTarget: track.id })}>Аудиоэффекты дорожки…</ContextMenuItem>
        )}
        {!isVideo && (
          <ContextMenuSub>
            <ContextMenuSubTrigger>Выход: {buses.find((b) => b.id === track.busId)?.name ?? 'Мастер'}</ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuCheckboxItem checked={!track.busId} onCheckedChange={() => updateTrack(track.id, { busId: null }, 'Выход дорожки: мастер')}>
                Мастер
              </ContextMenuCheckboxItem>
              {buses.map((b) => (
                <ContextMenuCheckboxItem key={b.id} checked={track.busId === b.id} onCheckedChange={() => updateTrack(track.id, { busId: b.id }, `Выход дорожки: ${b.name}`)}>
                  {b.name}
                </ContextMenuCheckboxItem>
              ))}
              {!buses.length && <ContextMenuItem disabled>Шин пока нет — «+» в окне мастера</ContextMenuItem>}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger>Цвет дорожки</ContextMenuSubTrigger>
          <ContextMenuSubContent className="grid grid-cols-4 gap-1 p-1.5">
            {TRACK_SWATCHES.map((c) => (
              <ContextMenuItem
                key={c}
                className={cn('size-6 rounded-sm p-0', track.color === c && 'ring-2 ring-white')}
                style={{ background: c }}
                onSelect={() => updateTrack(track.id, { color: c }, 'Цвет дорожки')}
              />
            ))}
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuItem onSelect={() => setEditing(true)}>Переименовать</ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={() => deleteTrack(track.id)}>
          Удалить дорожку
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
})

function Param({
  label,
  display,
  min,
  max,
  value,
  reset,
  onChange,
}: {
  label: string
  display: string
  min: number
  max: number
  value: number
  reset: number
  onChange: (v: number) => void
}) {
  return (
    <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground" onPointerDown={(e) => e.stopPropagation()}>
      <span className="w-10 shrink-0">{label}</span>
      <Slider
        min={min}
        max={max}
        step={(max - min) / 400}
        value={[value]}
        onPointerDown={beginGesture}
        onValueChange={([v]) => onChange(v)}
        onValueCommit={() => endGesture(label)}
        onDoubleClick={() => {
          beginGesture()
          onChange(reset)
          endGesture(label)
        }}
        className="flex-1"
      />
      <span className="w-14 shrink-0 text-right tabular">{display}</span>
    </div>
  )
}
