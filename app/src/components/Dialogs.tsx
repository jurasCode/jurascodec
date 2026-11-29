import { useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { commands, formatCombo, plannedShortcuts } from '@/lib/hotkeys'
import { FPS_OPTIONS, formatTimecode, parseTimecode } from '@/lib/time'
import { setCursor, useEditor } from '@/store/editor'

export function Dialogs() {
  return (
    <>
      <ShortcutsDialog />
      <ProjectPropsDialog />
      <GotoDialog />
    </>
  )
}

function ShortcutsDialog() {
  const open = useEditor((s) => s.shortcutsOpen)
  const [query, setQuery] = useState('')
  const groups = useMemo(() => {
    const qq = query.trim().toLowerCase()
    const rows = [
      ...commands.map((c) => ({ label: c.label, group: c.group, keys: c.keys, planned: false })),
      ...plannedShortcuts.map((p) => ({ label: p.label, group: p.group, keys: [p.keys], planned: true })),
    ].filter((r) => !qq || r.label.toLowerCase().includes(qq) || r.keys.some((k) => formatCombo(k).toLowerCase().includes(qq)))
    const map = new Map<string, typeof rows>()
    for (const r of rows) map.set(r.group, [...(map.get(r.group) ?? []), r])
    return [...map]
  }, [query])

  return (
    <Dialog open={open} onOpenChange={(v) => useEditor.setState({ shortcutsOpen: v })}>
      <DialogContent className="max-w-2xl sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Горячие клавиши</DialogTitle>
          <DialogDescription>
            Раскладка по умолчанию, совместимая с привычной схемой событийного монтажа. ⌘ используется вместо Ctrl, ⌥ —
            вместо Alt. Работает при любой раскладке клавиатуры.
          </DialogDescription>
        </DialogHeader>
        <Input placeholder="Поиск команды или клавиши…" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        <ScrollArea className="h-[60vh] pr-3">
          <div className="columns-2 gap-6">
            {groups.map(([group, rows]) => (
              <div key={group} className="mb-4 break-inside-avoid">
                <div className="mb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{group}</div>
                {rows.map((r) => (
                  <div key={r.label + r.keys[0]} className="flex items-center gap-2 py-0.5 text-xs">
                    <span className={cn('min-w-0 leading-snug', r.planned && 'text-muted-foreground')}>
                      {r.label}
                      {r.planned && <span className="ml-1 text-[10px] text-amber-400/80">скоро</span>}
                    </span>
                    <span className="ml-auto flex shrink-0 gap-1">
                      {r.keys.map((k) => (
                        <Kbd key={k}>{formatCombo(k)}</Kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  )
}

const RES_PRESETS = [
  { label: 'HD 1080p (1920×1080)', w: 1920, h: 1080 },
  { label: 'UHD 4K (3840×2160)', w: 3840, h: 2160 },
  { label: 'HD 720p (1280×720)', w: 1280, h: 720 },
  { label: 'Вертикальное 1080×1920', w: 1080, h: 1920 },
  { label: 'Квадрат 1080×1080', w: 1080, h: 1080 },
  { label: 'DCI 4K (4096×2160)', w: 4096, h: 2160 },
]

function ProjectPropsDialog() {
  const open = useEditor((s) => s.propsOpen)
  const project = useEditor((s) => s.project)
  const [draft, setDraft] = useState(project)
  const set = (p: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...p }))

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (v) setDraft(useEditor.getState().project)
        useEditor.setState({ propsOpen: v })
      }}
    >
      <DialogContent className="sm:max-w-md" onOpenAutoFocus={() => setDraft(useEditor.getState().project)}>
        <DialogHeader>
          <DialogTitle>Свойства проекта</DialogTitle>
          <DialogDescription>Формат кадра и частота кадров таймлайна.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-[110px_1fr] items-center gap-x-3 gap-y-2 text-xs">
          <span className="text-muted-foreground">Название</span>
          <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} />
          <span className="text-muted-foreground">Шаблон</span>
          <Select
            value={RES_PRESETS.find((p) => p.w === draft.width && p.h === draft.height)?.label ?? ''}
            onValueChange={(v) => {
              const p = RES_PRESETS.find((x) => x.label === v)!
              set({ width: p.w, height: p.h })
            }}
          >
            <SelectTrigger className="w-full">
              <SelectValue placeholder="Свой размер" />
            </SelectTrigger>
            <SelectContent>
              {RES_PRESETS.map((p) => (
                <SelectItem key={p.label} value={p.label}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-muted-foreground">Ширина × высота</span>
          <div className="flex items-center gap-2">
            <Input type="number" value={draft.width} onChange={(e) => set({ width: Math.max(16, +e.target.value) })} />
            ×
            <Input type="number" value={draft.height} onChange={(e) => set({ height: Math.max(16, +e.target.value) })} />
          </div>
          <span className="text-muted-foreground">Частота кадров</span>
          <Select value={String(draft.fps)} onValueChange={(v) => set({ fps: +v })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FPS_OPTIONS.map((f) => (
                <SelectItem key={f} value={String(f)}>
                  {f.toFixed(3).replace('.', ',')} {f === 29.97 || f === 59.94 ? '(drop-frame)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-muted-foreground">Частота звука</span>
          <Select value={String(draft.sampleRate)} onValueChange={(v) => set({ sampleRate: +v })}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[44100, 48000, 96000].map((r) => (
                <SelectItem key={r} value={String(r)}>
                  {r.toLocaleString('ru')} Гц
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => useEditor.setState({ propsOpen: false })}>
            Отмена
          </Button>
          <Button onClick={() => useEditor.setState({ project: draft, propsOpen: false })}>Применить</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function GotoDialog() {
  const open = useEditor((s) => s.gotoOpen)
  return (
    <Dialog open={open} onOpenChange={(v) => useEditor.setState({ gotoOpen: v })}>
      <DialogContent className="sm:max-w-xs">
        {/* содержимое монтируется при каждом открытии — поле сразу с текущим таймкодом */}
        <GotoForm />
      </DialogContent>
    </Dialog>
  )
}

function GotoForm() {
  const fps = useEditor((s) => s.project.fps)
  const [value, setValue] = useState(() => formatTimecode(useEditor.getState().cursor, fps))
  const submit = () => {
    const t = parseTimecode(value, fps)
    if (t !== null) setCursor(t)
    useEditor.setState({ gotoOpen: false })
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Перейти к</DialogTitle>
        <DialogDescription>Таймкод чч:мм:сс;кк или секунды.</DialogDescription>
      </DialogHeader>
      <Input
        className="font-tc"
        value={value}
        autoFocus
        onFocus={(e) => e.target.select()}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && submit()}
      />
      <DialogFooter>
        <Button onClick={submit}>Перейти</Button>
      </DialogFooter>
    </>
  )
}
