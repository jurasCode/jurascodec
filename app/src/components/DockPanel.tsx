import { useMemo, useState } from 'react'
import {
  AudioLines,
  Film,
  FolderInput,
  FolderOpen,
  Image as ImageIcon,
  Import,
  Layers,
  Loader2,
  Plus,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { ToolBtn } from '@/components/ToolBtn'
import { TrimmerTab } from "@/components/TrimmerTab"
import { TitleControls } from "@/components/TitleControls"
import { FxChain } from "@/components/FxChain"
import { TITLE_TEMPLATES } from "@/lib/titles"
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu"
import { dropProxy, makeProxy } from "@/lib/proxy"
import { log } from "@/lib/log"
import { openInTrimmer } from "@/lib/trimmer"
import { importDropped, pickAndImport, removeMedia } from "@/engine/media"
import { DND, FX_LIST, GENERATORS, TRANSITIONS } from '@/lib/dnd'
import { formatTimecode } from '@/lib/time'
import { cn } from '@/lib/utils'
import { addFx, liveUpdate, placeMedia, updateEvents, useEditor } from '@/store/editor'
import { beginGesture, endGesture } from '@/store/editor'
import type { DockTab, MediaItem, TLEvent } from '@/store/types'

const TABS: { id: DockTab; label: string }[] = [
  { id: "media", label: "Медиа проекта" },
  { id: "trimmer", label: "Trimmer" },
  { id: 'explorer', label: 'Проводник' },
  { id: 'transitions', label: 'Переходы' },
  { id: 'fx', label: 'Видеоэффекты' },
  { id: 'generators', label: 'Генераторы' },
  { id: 'notes', label: 'Заметки' },
]

export function DockPanel() {
  const tab = useEditor((s) => s.dockTab)
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => useEditor.setState({ dockTab: v as DockTab })}
      className="flex h-full gap-0 bg-card data-horizontal:flex-col-reverse"
    >
      <TabsList variant="line" className="h-7 w-full justify-start gap-0 overflow-x-auto rounded-none border-t px-1">
        {TABS.map((t) => (
          <TabsTrigger key={t.id} value={t.id} className="h-6 flex-none px-2 text-[11px]">
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList>
      <div className="min-h-0 flex-1">
        <TabsContent value="media" className="h-full">
          <MediaTab />
        </TabsContent>
        <TabsContent value="trimmer" className="h-full">
          <TrimmerTab />
        </TabsContent>
        <TabsContent value="explorer" className="h-full">
          <ExplorerTab />
        </TabsContent>
        <TabsContent value="transitions" className="h-full">
          <TransitionsTab />
        </TabsContent>
        <TabsContent value="fx" className="h-full">
          <FxTab />
        </TabsContent>
        <TabsContent value="generators" className="h-full">
          <GeneratorsTab />
        </TabsContent>
        <TabsContent value="notes" className="h-full p-2">
          <NotesTab />
        </TabsContent>
      </div>
    </Tabs>
  )
}

// ------------------------------------------------------------------ медиа проекта

type Filter = 'all' | 'video' | 'audio' | 'image'

function onFileDrop(e: React.DragEvent) {
  if (!e.dataTransfer.files.length) return
  e.preventDefault()
  void importDropped([...e.dataTransfer.files])
}

function MediaTab() {
  const media = useEditor((s) => s.media)
  const [filter, setFilter] = useState<Filter>('all')
  const [sel, setSel] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const list = useMemo(() => media.filter((m) => filter === 'all' || m.kind === filter), [media, filter])
  const counts = useMemo(
    () => ({
      all: media.length,
      video: media.filter((m) => m.kind === 'video').length,
      audio: media.filter((m) => m.kind === 'audio').length,
      image: media.filter((m) => m.kind === 'image').length,
    }),
    [media],
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-7 shrink-0 items-center gap-0.5 border-b px-1">
        <ToolBtn tip="Импорт медиа" cmd="project.import" onClick={() => void pickAndImport()}>
          <Import />
        </ToolBtn>
        <ToolBtn tip="Удалить из проекта" disabled={!sel} onClick={() => sel && removeMedia(sel)}>
          <Trash2 />
        </ToolBtn>
        <ToolBtn
          tip="Добавить на таймлайн в позицию курсора"
          disabled={!media.some((m) => m.id === sel && m.status === 'ready')}
          onClick={() => sel && placeMedia(sel, useEditor.getState().cursor, useEditor.getState().selectedTrackId)}
        >
          <Plus />
        </ToolBtn>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="w-28 shrink-0 border-r py-1 text-[11px]">
          {(
            [
              ['all', 'Все медиа', Layers],
              ['video', 'Видео', Film],
              ['audio', 'Аудио', AudioLines],
              ['image', 'Изображения', ImageIcon],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              className={cn(
                'flex w-full items-center gap-1.5 px-2 py-0.5 text-left hover:bg-accent',
                filter === id && 'bg-primary/20 text-primary',
              )}
            >
              <Icon className="size-3 shrink-0" />
              <span className="truncate">{label}</span>
              <span className="ml-auto text-muted-foreground">{counts[id]}</span>
            </button>
          ))}
        </div>
        <ScrollArea className="min-w-0 flex-1">
          <div
            className={cn('grid min-h-full grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2 p-2', over && 'bg-primary/10')}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes('Files')) {
                e.preventDefault()
                setOver(true)
              }
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              setOver(false)
              onFileDrop(e)
            }}
            onClick={() => setSel(null)}
          >
            {list.map((m) => (
              <MediaTile key={m.id} m={m} selected={sel === m.id} onSelect={() => setSel(m.id)} />
            ))}
            {!list.length && (
              <div className="col-span-full flex flex-col items-center justify-center gap-2 py-10 text-center text-muted-foreground">
                <FolderInput className="size-8 opacity-50" />
                <p>Перетащите сюда видео, аудио или изображения</p>
                <Button size="xs" variant="secondary" onClick={() => void pickAndImport()}>
                  Выбрать файлы…
                </Button>
              </div>
            )}
          </div>
        </ScrollArea>
      </div>
    </div>
  )
}

function MediaTile({ m, selected, onSelect }: { m: MediaItem; selected: boolean; onSelect: () => void }) {
  const fps = useEditor((s) => s.project.fps)
  const thumb = m.thumbs[Math.min(m.thumbs.length - 1, Math.floor(m.thumbs.length / 3))]?.src
  const ready = m.status === 'ready'
  const Icon = m.kind === 'video' ? Film : m.kind === 'audio' ? AudioLines : ImageIcon
  return (
    <ContextMenu>
    <ContextMenuTrigger asChild>
    <div
      draggable={ready || m.status === "loading"}
      onDragStart={(e) => {
        e.dataTransfer.setData(DND.media, m.id)
        // запасной канал: WebKit может отбросить нестандартный тип данных
        e.dataTransfer.setData('text/plain', `jc-media:${m.id}`)
        e.dataTransfer.effectAllowed = 'copy'
        log('drag start', { name: m.name, kind: m.kind, status: m.status })
      }}
      onClick={(e) => {
        e.stopPropagation()
        onSelect()
      }}
      onDoubleClick={() => ready && openInTrimmer(m.id)}
      title={`${m.name}\n${m.width ? `${m.width}×${m.height} · ` : ''}${(m.size / 1048576).toFixed(1)} МБ`}
      className={cn(
        'group cursor-default overflow-hidden rounded-md border bg-background/60 hover:border-foreground/30',
        selected && 'border-primary ring-1 ring-primary',
      )}
    >
      <div
        className={cn(
          'relative flex aspect-video items-center justify-center bg-black/60',
          m.status === 'offline' && 'offline-hatch',
        )}
      >
        {thumb ? (
          <img src={thumb} alt="" className="h-full w-full object-cover" draggable={false} />
        ) : m.kind === 'audio' && m.peaks ? (
          <MiniWave peaks={m.peaks} />
        ) : (
          <Icon className="size-6 text-muted-foreground" />
        )}
        {m.status === 'loading' && <Loader2 className="absolute size-4 animate-spin text-white" />}
        {m.kind === 'video' && m.proxyState && m.proxyState !== 'none' && (
          <span
            title={
              m.proxyState === 'ready'
                ? 'Прокси готов: превью идёт по лёгкой копии, рендер — из оригинала'
                : m.proxyState === 'error'
                  ? 'Прокси не создан'
                  : 'Создаётся прокси для плавного превью'
            }
            className={cn(
              'absolute top-1 left-1 overflow-hidden rounded px-1 text-[9px] font-semibold',
              m.proxyState === 'ready' ? 'bg-emerald-500/80 text-black' : m.proxyState === 'error' ? 'bg-destructive text-white' : 'bg-black/70 text-white',
            )}
          >
            {m.proxyState === 'making' ? `прокси ${Math.round((m.proxyProgress ?? 0) * 100)}%` : m.proxyState === 'queued' ? 'прокси…' : 'прокси'}
            {m.proxyState === 'making' && (
              <span className="absolute bottom-0 left-0 h-px bg-emerald-400" style={{ width: `${(m.proxyProgress ?? 0) * 100}%` }} />
            )}
          </span>
        )}
        {m.status === 'error' && <TriangleAlert className="absolute size-4 text-destructive" />}
        {m.duration > 0 && Number.isFinite(m.duration) && (
          <span className="font-tc absolute right-1 bottom-0.5 rounded bg-black/70 px-1 text-[9px] text-white">
            {formatTimecode(m.duration, fps)}
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 px-1.5 py-1">
        <Icon className="size-3 shrink-0 text-muted-foreground" />
        <span className="truncate text-[11px]">{m.name}</span>
      </div>
    </div>
    </ContextMenuTrigger>
    <ContextMenuContent className="w-60">
      <ContextMenuItem disabled={!ready} onSelect={() => openInTrimmer(m.id)}>
        Открыть в Trimmer
      </ContextMenuItem>
      {m.kind === 'video' && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={!ready || !m.path || m.proxyState === 'ready' || m.proxyState === 'making' || m.proxyState === 'queued'} onSelect={() => makeProxy(m.id)}>
            Создать прокси для плавного превью
          </ContextMenuItem>
          <ContextMenuItem disabled={m.proxyState !== 'ready'} onSelect={() => dropProxy(m.id)}>
            Не использовать прокси
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={() => removeMedia(m.id)}>
        Удалить из проекта
      </ContextMenuItem>
    </ContextMenuContent>
    </ContextMenu>
  )
}

function MiniWave({ peaks }: { peaks: Float32Array }) {
  const n = 48
  const step = Math.max(1, Math.floor(peaks.length / n))
  const bars = Array.from({ length: n }, (_, i) => {
    let m = 0
    for (let j = i * step; j < Math.min(peaks.length, (i + 1) * step); j++) m = Math.max(m, peaks[j])
    return m
  })
  return (
    <div className="flex h-3/4 w-full items-center gap-px px-2">
      {bars.map((v, i) => (
        <div key={i} className="flex-1 rounded-sm bg-emerald-400/80" style={{ height: `${Math.max(4, v * 100)}%` }} />
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ проводник

function ExplorerTab() {
  return (
    <div
      className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center text-muted-foreground"
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={onFileDrop}
    >
      <FolderOpen className="size-10 opacity-40" />
      <p className="max-w-64">Выберите файлы на диске или перетащите их из Finder прямо на таймлайн.</p>
      <Button size="xs" variant="secondary" onClick={() => void pickAndImport()}>
        Выбрать файлы…
      </Button>
    </div>
  )
}

// ------------------------------------------------------------------ переходы

function TransitionsTab() {
  return (
    <ScrollArea className="h-full">
      <p className="px-3 pt-2 text-[11px] text-muted-foreground">
        Перетащите переход на начало или конец события. Наложение событий на одной дорожке создаёт кроссфейд
        автоматически.
      </p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2 p-2">
        {TRANSITIONS.map((t) => (
          <div
            key={t.type}
            draggable
            onDragStart={(e) => e.dataTransfer.setData(DND.transition, t.type)}
            className="cursor-grab overflow-hidden rounded-md border bg-background/60 hover:border-foreground/30"
            title={t.hint}
          >
            <TransitionPreview type={t.type} />
            <div className="px-1.5 py-1 text-[11px]">{t.label}</div>
          </div>
        ))}
      </div>
    </ScrollArea>
  )
}

function TransitionPreview({ type }: { type: string }) {
  const a = 'bg-gradient-to-br from-sky-500 to-indigo-600'
  const b = 'bg-gradient-to-br from-amber-400 to-rose-500'
  return (
    <div className="relative aspect-video overflow-hidden">
      <div className={cn('absolute inset-0', a)} />
      <div
        className={cn('absolute inset-0', b)}
        style={{
          animation: `jc-tr-${type} 2.4s ease-in-out infinite alternate`,
        }}
      />
      <style>{`
        @keyframes jc-tr-fade { from { opacity: 0 } to { opacity: 1 } }
        @keyframes jc-tr-dip { 0% { opacity: 0; filter: brightness(0) } 50% { opacity: 1; filter: brightness(0) } 100% { opacity: 1; filter: brightness(1) } }
        @keyframes jc-tr-wipe { from { clip-path: inset(0 100% 0 0) } to { clip-path: inset(0 0 0 0) } }
        @keyframes jc-tr-iris { from { clip-path: circle(0% at 50% 50%) } to { clip-path: circle(75% at 50% 50%) } }
      `}</style>
    </div>
  )
}

// ------------------------------------------------------------------ видеоэффекты

function FxTab() {
  // find возвращает тот же объект — без лишних перерисовок (filter давал бесконечный цикл)
  const target: TLEvent | undefined = useEditor((s) => s.doc.events.find((e) => s.selectedIds.includes(e.id) && e.kind === 'video'))
  return (
    <div className="flex h-full">
      <ScrollArea className="min-w-0 flex-1">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2 p-2">
          {FX_LIST.map((f) => (
            <div
              key={f.type}
              draggable
              onDragStart={(e) => e.dataTransfer.setData(DND.fx, f.type)}
              onDoubleClick={() => addFx(useEditor.getState().selectedIds, f.type)}
              title="Перетащите на событие или дважды щёлкните, чтобы применить к выделенным"
              className="cursor-grab overflow-hidden rounded-md border bg-background/60 hover:border-foreground/30"
            >
              <div
                className="aspect-video bg-[conic-gradient(at_30%_40%,#f59e0b,#ef4444,#8b5cf6,#0ea5e9,#22c55e,#f59e0b)]"
                style={{ filter: previewFilter(f.type) }}
              />
              <div className="px-1.5 py-1 text-[11px]">{f.label}</div>
            </div>
          ))}
        </div>
      </ScrollArea>
      <div className="w-52 shrink-0 border-l">
        <div className="flex h-7 items-center border-b px-2 text-[11px] font-medium">
          Цепочка эффектов {target ? `— ${target.name || 'событие'}` : ''}
        </div>
        {!target && <p className="p-2 text-[11px] text-muted-foreground">Выделите видеособытие на таймлайне.</p>}
        {target && <FxChain e={target} />}
      </div>
    </div>
  )
}

function previewFilter(t: string) {
  switch (t) {
    case 'brightness':
      return 'brightness(1.5)'
    case 'contrast':
      return 'contrast(1.8)'
    case 'saturate':
      return 'saturate(2.5)'
    case 'grayscale':
      return 'grayscale(1)'
    case 'sepia':
      return 'sepia(1)'
    case 'hue':
      return 'hue-rotate(120deg)'
    case 'invert':
      return 'invert(1)'
    case 'color':
      return 'saturate(1.6) contrast(1.2) sepia(0.25)'
    case 'chromakey':
      return 'hue-rotate(80deg) saturate(2)'
    case 'blur':
      return 'blur(3px)'
  }
}

// ------------------------------------------------------------------ генераторы

function GeneratorsTab() {
  const target = useEditor((s) => s.doc.events.find((e) => s.selectedIds.includes(e.id) && e.gen))
  return (
    <div className="flex h-full">
      <ScrollArea className="min-w-0 flex-1">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(92px,1fr))] gap-2 p-2">
          <div className="col-span-full text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Шаблоны титров</div>
          {TITLE_TEMPLATES.map((g) => (
            <div
              key={g.label}
              draggable
              onDragStart={(e) => e.dataTransfer.setData(DND.generator, JSON.stringify(g))}
              title="Перетащите на таймлайн"
              className="cursor-grab overflow-hidden rounded-md border bg-background/60 hover:border-foreground/30"
            >
              <div className="relative aspect-video bg-gradient-to-br from-slate-700 to-slate-900">
                <span
                  className="absolute truncate px-1 font-semibold text-white"
                  style={{
                    left: g.gen.align === 'left' ? '6%' : '50%',
                    top: `${(g.gen.y ?? 0.5) * 100}%`,
                    transform: `translate(${g.gen.align === 'left' ? 0 : -50}%, -50%)`,
                    fontSize: Math.max(7, (g.gen.size ?? 0.1) * 60),
                    background: g.gen.box ? 'rgba(0,0,0,0.6)' : undefined,
                  }}
                >
                  {g.gen.text.split('\n')[0]}
                </span>
              </div>
              <div className="px-1.5 py-1 text-[11px]">{g.label}</div>
            </div>
          ))}
          <div className="col-span-full text-[10px] font-medium tracking-wide text-muted-foreground uppercase">Генераторы</div>
          {GENERATORS.map((g) => (
            <div
              key={g.label}
              draggable
              onDragStart={(e) => e.dataTransfer.setData(DND.generator, JSON.stringify(g))}
              className="cursor-grab overflow-hidden rounded-md border bg-background/60 hover:border-foreground/30"
            >
              <div className="flex aspect-video items-center justify-center text-[10px]" style={genSwatch(g.gen)}>
                {g.gen.type === 'text' && <span className="font-semibold text-white">Aa</span>}
              </div>
              <div className="px-1.5 py-1 text-[11px]">{g.label}</div>
            </div>
          ))}
        </div>
      </ScrollArea>
      {target?.gen && (
        <div className={target.gen.type === "text" ? "w-64 shrink-0 space-y-2 overflow-y-auto border-l p-2 text-[11px]" : "w-52 shrink-0 space-y-2 border-l p-2 text-[11px]"}>
          <div className="font-medium">Параметры генератора</div>
          {target.gen.type === 'text' && (
            <textarea
              className="h-20 w-full resize-none rounded-md border bg-background p-1.5 text-xs outline-none focus:border-primary"
              value={target.gen.text}
              onFocus={beginGesture}
              onBlur={() => endGesture('Текст')}
              onChange={(e) => {
                const text = e.target.value
                liveUpdate((d) => ({
                  ...d,
                  events: d.events.map((x) => (x.id === target.id && x.gen ? { ...x, gen: { ...x.gen, text } } : x)),
                }))
              }}
            />
          )}
          {target.gen.type === 'text' && <TitleControls e={target} />}
          {(['color', 'color2'] as const).map((k) =>
            k === 'color2' && !['gradient', 'checker'].includes(target.gen!.type) ? null : (
              <label key={k} className="flex items-center gap-2">
                <span className="w-16 text-muted-foreground">{k === 'color' ? 'Цвет' : 'Цвет 2'}</span>
                <Input
                  type="color"
                  className="h-6 w-14 p-0.5"
                  value={target.gen![k]}
                  onChange={(e) =>
                    updateEvents(
                      [target.id],
                      (x) => (x.gen ? { ...x, gen: { ...x.gen, [k]: e.target.value } } : x),
                      'Цвет генератора',
                    )
                  }
                />
              </label>
            ),
          )}
        </div>
      )}
    </div>
  )
}

function genSwatch(g: { type: string; color: string; color2: string }): React.CSSProperties {
  switch (g.type) {
    case 'gradient':
      return { background: `linear-gradient(135deg, ${g.color}, ${g.color2})` }
    case 'checker':
      return { background: `repeating-conic-gradient(${g.color} 0 25%, ${g.color2} 0 50%) 0 0/16px 16px` }
    case 'bars':
      return {
        background:
          'linear-gradient(90deg,#c0c0c0 0 14.3%,#c0c000 0 28.6%,#00c0c0 0 42.9%,#00c000 0 57.1%,#c000c0 0 71.4%,#c00000 0 85.7%,#0000c0 0)',
      }
    case 'noise':
      return { background: 'repeating-radial-gradient(#777 0 1px, #222 1px 2px)' }
    case 'text':
      return { background: '#18181b' }
    default:
      return { background: g.color, boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.1)' }
  }
}

// ------------------------------------------------------------------ заметки

function NotesTab() {
  const notes = useEditor((s) => s.notes)
  return (
    <textarea
      className="h-full w-full resize-none rounded-md border bg-background p-2 text-xs outline-none focus:border-primary"
      placeholder="Заметки к проекту…"
      value={notes}
      onChange={(e) => useEditor.setState({ notes: e.target.value })}
    />
  )
}
