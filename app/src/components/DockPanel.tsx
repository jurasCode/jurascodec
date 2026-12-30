import { lazy, Suspense, useEffect, useRef } from 'react'
import { Mixer } from './Mixer'
import { Ellipsis } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from './ui/dropdown-menu'
import { MediaTab } from './MediaTab'
import {
  FolderOpen,
} from 'lucide-react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { TrimmerTab } from "@/components/TrimmerTab"
import { TitleControls } from "@/components/TitleControls"
import { FxChain } from "@/components/FxChain"
import { TITLE_TEMPLATES } from "@/lib/titles"
import { importDropped, pickAndImport } from "@/engine/media"
import { DND, FX_LIST, GENERATORS, TRANSITIONS } from '@/lib/dnd'
import { cn } from '@/lib/utils'
import { addFx, liveUpdate, updateEvents, useEditor } from '@/store/editor'
import { beginGesture, endGesture } from '@/store/editor'
import type { DockTab, TLEvent } from '@/store/types'

const EditDetails = lazy(() => import("./EditDetails"))

const TABS: { id: DockTab; label: string }[] = [
  { id: "media", label: "Медиа" },
  { id: "mixer", label: "Микшер" },
  { id: "trimmer", label: "Триммер" },
  { id: 'explorer', label: 'Проводник' },
  { id: 'transitions', label: 'Переходы' },
  { id: 'fx', label: 'Видеоэффекты' },
  { id: 'generators', label: 'Генераторы' },
  { id: 'details', label: 'Монтажный список' },
  { id: 'notes', label: 'Заметки' },
]

export function DockPanel() {
  const tab = useEditor((s) => s.dockTab)
  const strip=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const el=strip.current?.querySelector<HTMLElement>('[aria-selected=true]')
    if(!el||!strip.current)return
    const {left,right}=el.getBoundingClientRect(),box=strip.current.getBoundingClientRect()
    if(left<box.left)strip.current.scrollLeft+=left-box.left
    if(right>box.right)strip.current.scrollLeft+=right-box.right
  },[tab])
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => useEditor.setState({ dockTab: v as DockTab })}
      className="flex h-full gap-0 bg-card data-horizontal:flex-col-reverse"
    >
      <div className="flex h-8 min-w-0 shrink-0 items-center border-t bg-[#202329]">
      <div ref={strip} className="min-w-0 flex-1 overflow-x-auto [scrollbar-width:none]">
      <TabsList variant="line" className="h-7 justify-start gap-0 rounded-none px-1">
        {TABS.map((t) => (
          <TabsTrigger key={t.id} value={t.id} className="h-6 flex-none px-2 text-[11px]">
            {t.label}
          </TabsTrigger>
        ))}
      </TabsList></div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><button type="button" className="grid size-7 shrink-0 place-items-center border-l text-muted-foreground hover:text-white" aria-label="Все панели"><Ellipsis size={15}/></button></DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="end"><DropdownMenuRadioGroup value={tab} onValueChange={v=>useEditor.setState({dockTab:v as DockTab})}>
          {TABS.map(t=><DropdownMenuRadioItem key={t.id} value={t.id}>{t.label}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup></DropdownMenuContent>
      </DropdownMenu></div>
      <div className="min-h-0 flex-1">
        <TabsContent value="mixer" className="h-full"><Mixer/></TabsContent>
        <TabsContent value="details" className="h-full"><Suspense fallback={null}><EditDetails/></Suspense></TabsContent>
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

function onFileDrop(e: React.DragEvent) {
  if (!e.dataTransfer.files.length) return
  e.preventDefault()
  void importDropped([...e.dataTransfer.files])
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
