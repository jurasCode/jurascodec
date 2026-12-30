import { useShortcutChanges } from '@/lib/hotkeys'
import { memo, useState } from 'react'
import { watchPointer } from '@/lib/pointer'
import { levelText } from '@/lib/eventControls'
import { AudioLines, Film, Move, GripVertical, Layers2 } from 'lucide-react'
import { HistorySlider } from '@/components/HistorySlider'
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
  cancelGesture,
  moveTrack,
  duplicateTrack,
  deleteTrack,
  endGesture,
  insertTrack,
  updateTrack,
  useEditor,
} from '@/store/editor'
import type { Track, BlendMode } from '@/store/types'

export const HEADER_W = 236

const TRACK_SWATCHES = ['#6b8afd', '#3fae7a', '#e0a33c', '#d4576b', '#9b6bdf', '#3bb8c4', '#c27c4e', '#8a8f98']

const fmtPan = (p: number) => (Math.abs(p) < 0.005 ? 'Центр' : p < 0 ? `${Math.round(-p * 100)}% Л` : `${Math.round(p * 100)}% П`)

function FlagBtn({ on, label, title, onClick, tone }: { on: boolean; label: React.ReactNode; title: string; onClick: () => void; tone: string }) {
  return (
    <button
      title={title}
      aria-label={title} aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className={cn(
        'grid h-[19px] w-[22px] shrink-0 place-items-center rounded-[4px] border text-[10px] font-semibold leading-none',
        on ? tone : 'border-white/10 bg-white/5 text-muted-foreground hover:text-foreground',
      )}
    >
      {label}
    </button>
  )
}

const NO_BUSES: import('@/store/types').Bus[] = []

export const TrackHeader = memo(function TrackHeader({ track, index }: { track: Track; index: number }) {
  useShortcutChanges()
  const selected = useEditor((s) => s.selectedTrackId === track.id)
  const buses = useEditor((s) => s.doc.buses ?? NO_BUSES)
  const last = useEditor(s=>s.doc.tracks.length-1===index)
  const [editing, setEditing] = useState(false)
  const isVideo = track.kind === 'video'
  const Icon = isVideo ? Film : AudioLines

  const startResize = (e: React.PointerEvent) => {
    e.stopPropagation()
    e.preventDefault()
    const {doc,gestureStart}=useEditor.getState()
    if(gestureStart || e.button!==0)return
    beginGesture()
    watchPointer(e,{
      move:ev=>{
        if(useEditor.getState().gestureStart===doc)updateTrack(track.id,{height:Math.min(300,Math.max(36,track.height+ev.clientY-e.clientY))})
      },
      end:()=>{if(useEditor.getState().gestureStart===doc)endGesture('Высота дорожки')},
      cancel:()=>cancelGesture(doc),
    })
  }
  const reorder = (ev:React.PointerEvent)=>{
    const {doc,gestureStart}=useEditor.getState()
    if(ev.button!==0 || gestureStart)return
    const start=ev.currentTarget.getBoundingClientRect().top-doc.tracks.slice(0,index).reduce((a,t)=>a+t.height,0)
    ev.preventDefault()
    beginGesture()
    watchPointer(ev,{
      move:pe=>{
        if(Math.abs(pe.clientY-ev.clientY)<4||useEditor.getState().gestureStart!==doc)return
        let y=pe.clientY-start
        let i=0
        while(i<doc.tracks.length-1 && y>doc.tracks[i].height) y-=doc.tracks[i++].height
        moveTrack(track.id,i,true)
      },
      end:()=>{if(useEditor.getState().gestureStart===doc)endGesture('Перемещение дорожки')},
      cancel:()=>cancelGesture(doc),
    })
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-track-id={track.id}
          onPointerDown={() => useEditor.setState({ selectedTrackId: track.id, focusedArea: 'tracklist' })}
          className={cn(
            'jc-track-header sticky left-0 z-10 flex shrink-0 overflow-hidden border-r border-b border-black/50',
            selected ? 'bg-[oklch(0.3_0.02_260)]' : 'bg-[oklch(0.235_0.006_265)]',
          )}
          style={{ width: HEADER_W, height: track.height }}
        >
          <button type="button" className="jc-track-handle" onPointerDown={reorder}
            style={{'--track':track.color} as React.CSSProperties} aria-label={'Дорожка '+(index+1)} title="Перетащите для изменения порядка · Двойной щелчок для сворачивания"
            onDoubleClick={()=>updateTrack(track.id,{height:track.height>40?36:isVideo?76:68},'Размер дорожки')}
            onKeyDown={e=>{ if(e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();moveTrack(track.id,index+(e.key==='ArrowUp'?-1:1))}}}>
            <span>{index+1}</span><Icon size={14}/>{track.height>56&&<GripVertical size={12}/>}
          </button>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 px-1.5 pt-1">
            <div className="flex items-center gap-1">
              {editing ? (
                <input
                  autoFocus
                  defaultValue={track.name}
                  className="h-4 min-w-0 flex-1 rounded-sm border border-primary bg-background px-1 text-[11px] outline-none"
                  onBlur={(e) => {
                    if(e.target.value!==track.name)updateTrack(track.id, { name: e.target.value }, 'Переименование дорожки')
                    setEditing(false)
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation()
                    if(e.key === 'Escape') e.currentTarget.value=track.name
                    if (e.key === 'Enter' || e.key === 'Escape') (e.target as HTMLInputElement).blur()
                  }}
                />
              ) : (
                <span
                  className="min-w-0 flex-1 truncate text-[11px] font-medium text-foreground/95"
                  onDoubleClick={() => setEditing(true)}
                  title="Двойной щелчок — переименовать"
                >
                  {track.name || (isVideo ? 'Видео' : 'Аудио')}
                </span>
              )}
              {isVideo && (
                <FlagBtn
                  on={!!track.motion && (track.motion.x !== 0 || track.motion.y !== 0 || track.motion.scale !== 1 || track.motion.rotation !== 0)}
                  label={<Move size={13}/>}
                  title="Движение дорожки (Track Motion)"
                  tone="border-violet-400 bg-violet-400/80 text-black"
                  onClick={() => useEditor.setState({ motionTarget: { kind: "track", id: track.id } })}
                />
              )}
              {isVideo && <FlagBtn on={!!track.videoFx?.some(f=>!f.bypass)}
                label="FX" title="Эффекты клипов видеодорожки" tone="border-sky-400 bg-sky-400/80 text-black"
                onClick={()=>useEditor.setState({fxTarget:'track:'+track.id})}/>}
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
                display={isVideo ? `${Math.round(track.level * 100)}%` : levelText(track.level,true)}
                min={0}
                max={isVideo ? 1 : 2}
                value={track.level}
                reset={1}
                onChange={(v) => updateTrack(track.id, { level: v })}
              />
            )}
            {isVideo && track.height >= 68 && <label className="jc-track-blend">
              <Layers2 size={12}/>
              <select aria-label="Режим наложения" value={track.blend??'normal'} onChange={ev=>updateTrack(track.id,{blend:ev.target.value as BlendMode},'Режим наложения')}>
                {BLEND_MODES.map(b=><option key={b.id} value={b.id}>{b.label}</option>)}
              </select>
            </label>}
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
            className="absolute inset-x-0 bottom-0 h-1 cursor-row-resize hover:bg-sky-300/50"
            onDoubleClick={()=>updateTrack(track.id,{height:isVideo?76:68},'Высота дорожки')}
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
        <ContextMenuItem onSelect={() => duplicateTrack(track.id)}>Дублировать дорожку</ContextMenuItem>
        <ContextMenuItem disabled={index===0} onSelect={() => moveTrack(track.id,index-1)}>Переместить выше</ContextMenuItem>
        <ContextMenuItem disabled={last} onSelect={() => moveTrack(track.id,index+1)}>Переместить ниже</ContextMenuItem>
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
      <HistorySlider
        min={min}
        max={max}
        step={(max - min) / 400}
        value={[value]}
        onValueChange={([v]) => onChange(v)}
        historyLabel={label}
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
