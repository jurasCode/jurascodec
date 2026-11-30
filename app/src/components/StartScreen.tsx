import { useEffect, useState } from "react"
import { Clock, FileVideo, FolderOpen, History, RectangleHorizontal, RectangleVertical, Square, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { invoke } from '@tauri-apps/api/core'
import { markClean } from '@/lib/dirty'
import { getSetting, setSetting } from '@/lib/settings'
import { autosaveInfo, getRecents, openProject, openProjectPath, removeRecent, restoreAutosave, type RecentProject } from '@/lib/projectFile'
import { cn } from '@/lib/utils'
import { newProject, useEditor } from '@/store/editor'

type Orientation = 'horizontal' | 'vertical' | 'square'

const RESOLUTIONS: Record<Orientation, { w: number; h: number; label: string }[]> = {
  horizontal: [
    { w: 1280, h: 720, label: 'HD 720p' },
    { w: 1920, h: 1080, label: 'Full HD 1080p' },
    { w: 2560, h: 1440, label: '2K 1440p' },
    { w: 3840, h: 2160, label: '4K UHD' },
  ],
  vertical: [
    { w: 720, h: 1280, label: 'HD 720p' },
    { w: 1080, h: 1920, label: 'Full HD 1080p' },
    { w: 1440, h: 2560, label: '2K 1440p' },
    { w: 2160, h: 3840, label: '4K UHD' },
  ],
  square: [
    { w: 1080, h: 1080, label: '1080 × 1080' },
    { w: 2160, h: 2160, label: '2160 × 2160' },
  ],
}

const FPS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60]

const ORIENT: { id: Orientation; label: string; hint: string; Icon: typeof Square }[] = [
  { id: 'horizontal', label: 'Горизонтальный', hint: '16:9 · YouTube, ТВ', Icon: RectangleHorizontal },
  { id: 'vertical', label: 'Вертикальный', hint: '9:16 · Reels, Shorts, TikTok', Icon: RectangleVertical },
  { id: 'square', label: 'Квадратный', hint: '1:1 · соцсети', Icon: Square },
]

type Prefs = ReturnType<typeof getSetting<'newProject'>>
const loadPrefs = (): Prefs => getSetting('newProject')

const fmtFps = (f: number) => (Number.isInteger(f) ? String(f) : f.toFixed(f === 23.976 ? 3 : 2).replace('.', ','))
const fmtDate = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(+d) ? '' : d.toLocaleString('ru', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Экран при запуске и по ⌘N: параметры нового проекта и список недавних. */
export function StartScreen() {
  const open = useEditor((s) => s.startOpen)
  if (!open) return null
  return <StartPanel />
}

function StartPanel() {
  const cancelable = useEditor((s) => s.startCancelable)
  const [prefs, setPrefs] = useState(loadPrefs)
  const [name, setName] = useState('Новый проект')
  const [recents, setRecents] = useState<RecentProject[]>(getRecents)
  const [exists, setExists] = useState<Record<string, boolean>>({})
  const [auto] = useState(autosaveInfo)

  const list = RESOLUTIONS[prefs.orientation]
  const res = list[Math.min(prefs.res, list.length - 1)]

  // проекты на этом Mac (Spotlight): видны, даже если список недавних пуст
  useEffect(() => {
    void invoke<{ path: string; modified: number }[]>('find_projects').then(async (found) => {
      const known = new Set(getRecents().map((r) => r.path))
      const extra: RecentProject[] = []
      for (const f of found.filter((x) => !known.has(x.path)).slice(0, 20)) {
        try {
          const p = JSON.parse(await invoke<string>('read_text', { path: f.path })) as {
            project: { name: string; width: number; height: number; fps: number }
            doc: { events: unknown[] }
          }
          extra.push({
            path: f.path,
            name: p.project.name,
            width: p.project.width,
            height: p.project.height,
            fps: p.project.fps,
            modified: new Date(f.modified).toISOString(),
            events: p.doc.events.length,
          })
        } catch {
          /* не проект или повреждён — пропускаем */
        }
      }
      if (extra.length)
        setRecents((r) => {
          // без повторов: эффект может выполниться дважды, а Spotlight — вернуть путь несколько раз
          const seen = new Set<string>()
          return [...r, ...extra]
            .filter((x) => (seen.has(x.path) ? false : (seen.add(x.path), true)))
            .sort((a, b) => +new Date(b.modified) - +new Date(a.modified))
        })
    })
  }, [])

  // проверяем, на месте ли файлы недавних проектов
  useEffect(() => {
    if (!recents.length) return
    void invoke<(number | null)[]>('stat_paths', { paths: recents.map((r) => r.path) }).then((sizes) =>
      setExists(Object.fromEntries(recents.map((r, i) => [r.path, sizes[i] !== null]))),
    )
  }, [recents])

  const set = (p: Partial<Prefs>) => setPrefs((x) => ({ ...x, ...p }))

  const create = () => {
    setSetting('newProject', prefs)
    newProject({ name: name.trim() || 'Без названия', width: res.w, height: res.h, fps: prefs.fps })
    markClean()
    useEditor.setState({ startOpen: false, startCancelable: false })
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Новый проект" className="fixed inset-0 z-50 flex items-center justify-center bg-background/95 p-6 backdrop-blur-sm">
      <div className="flex h-full max-h-[640px] w-full max-w-[980px] overflow-hidden rounded-2xl border bg-card shadow-2xl">
        {/* ------------------------------------------------ новый проект */}
        <div className="flex min-w-0 flex-[1.15] flex-col p-7">
          <div className="mb-6 flex items-center gap-3">
            <img src="/favicon.png" alt="" className="size-9 rounded-lg" draggable={false} />
            <div>
              <h1 className="text-lg font-semibold tracking-tight">Новый проект</h1>
              <p className="text-xs text-muted-foreground">Выберите формат кадра — его можно изменить позже в свойствах проекта</p>
            </div>
          </div>

          <div className="space-y-5 overflow-y-auto pr-1">
            <section>
              <Label>Ориентация</Label>
              <div className="grid grid-cols-3 gap-2">
                {ORIENT.map(({ id, label, hint, Icon }) => (
                  <button
                    key={id}
                    onClick={() => set({ orientation: id, res: id === 'square' ? 0 : 1 })}
                    className={cn(
                      'flex flex-col items-center gap-1.5 rounded-xl border px-2 py-3.5 transition-colors',
                      prefs.orientation === id ? 'border-primary bg-primary/12 ring-1 ring-primary' : 'hover:border-foreground/30 hover:bg-accent/40',
                    )}
                  >
                    <Icon className={cn('size-7', prefs.orientation === id ? 'text-primary' : 'text-muted-foreground')} strokeWidth={1.5} />
                    <span className="text-xs font-medium">{label}</span>
                    <span className="text-[10.5px] text-muted-foreground">{hint}</span>
                  </button>
                ))}
              </div>
            </section>

            <section>
              <Label>Разрешение</Label>
              <div className="grid grid-cols-4 gap-2">
                {list.map((r, i) => (
                  <Chip key={r.label} active={res === r} onClick={() => set({ res: i })}>
                    <span className="font-medium">{r.label}</span>
                    <span className="text-[10.5px] text-muted-foreground tabular">
                      {r.w}×{r.h}
                    </span>
                  </Chip>
                ))}
              </div>
            </section>

            <section>
              <Label>Частота кадров</Label>
              <div className="grid grid-cols-8 gap-1.5">
                {FPS.map((f) => (
                  <Chip key={f} active={prefs.fps === f} onClick={() => set({ fps: f })} compact>
                    <span className="font-medium tabular">{fmtFps(f)}</span>
                  </Chip>
                ))}
              </div>
              <p className="mt-1.5 text-[10.5px] text-muted-foreground">
                25 — Европа/ТВ, 29,97 и 30 — интернет и США, 50/60 — плавное движение, 23,976/24 — кино
              </p>
            </section>

            <section>
              <Label>Название</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && create()} className="h-9" />
            </section>
          </div>

          <div className="mt-auto flex items-center gap-3 pt-5">
            <span className="text-xs text-muted-foreground tabular">
              {res.w}×{res.h} · {fmtFps(prefs.fps)} к/с
            </span>
            {cancelable && (
              <Button variant="ghost" className="ml-auto" onClick={() => useEditor.setState({ startOpen: false, startCancelable: false })}>
                Отмена
              </Button>
            )}
            <Button className={cn(!cancelable && 'ml-auto')} onClick={create}>
              Создать проект
            </Button>
          </div>
        </div>

        {/* ------------------------------------------------ существующие проекты */}
        <div className="flex w-[360px] shrink-0 flex-col border-l bg-background/40">
          <div className="flex items-center gap-2 px-5 pt-7 pb-3">
            <History className="size-4 text-muted-foreground" />
            <h2 className="text-sm font-semibold">Проекты</h2>
          </div>
          <ScrollArea className="min-h-0 flex-1 px-3">
            {auto && (
              <button
                onClick={() => void restoreAutosave()}
                className="mb-2 flex w-full items-start gap-3 rounded-lg border border-dashed border-amber-500/50 bg-amber-500/5 px-3 py-2.5 text-left hover:bg-amber-500/10"
              >
                <Clock className="mt-0.5 size-4 shrink-0 text-amber-400" />
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium">Восстановить: {auto.name}</div>
                  <div className="text-[10.5px] text-muted-foreground">
                    {["автосохранение", fmtDate(auto.modified), `событий: ${auto.events}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </button>
            )}
            {!recents.length && !auto && (
              <p className="px-2 py-8 text-center text-xs text-muted-foreground">Здесь появятся сохранённые проекты</p>
            )}
            {recents.map((r) => {
              const missing = exists[r.path] === false
              return (
                <div
                  key={r.path}
                  className={cn('group relative mb-1 flex items-start gap-3 rounded-lg px-3 py-2.5', missing ? 'opacity-50' : 'cursor-pointer hover:bg-accent/50')}
                  onClick={() => !missing && void openProjectPath(r.path)}
                  title={r.path}
                >
                  <FileVideo className="mt-0.5 size-4 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium">{r.name}</div>
                    <div className="text-[10.5px] text-muted-foreground tabular">
                      {r.width}×{r.height} · {fmtFps(r.fps)} к/с · {fmtDate(r.modified)}
                    </div>
                    <div className="truncate text-[10px] text-muted-foreground/70">{missing ? 'файл не найден' : r.path}</div>
                  </div>
                  <button
                    className="absolute top-2 right-2 rounded p-0.5 text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-accent hover:text-foreground"
                    title="Убрать из списка"
                    onClick={(e) => {
                      e.stopPropagation()
                      removeRecent(r.path)
                      setRecents(getRecents())
                    }}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              )
            })}
          </ScrollArea>
          <div className="border-t p-3">
            <Button variant="secondary" className="w-full" onClick={() => void openProject()}>
              <FolderOpen /> Открыть проект…
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function Label({ children }: { children: React.ReactNode }) {
  return <div className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">{children}</div>
}

function Chip({ active, onClick, children, compact }: { active: boolean; onClick: () => void; children: React.ReactNode; compact?: boolean }) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex flex-col items-center gap-0.5 rounded-lg border text-xs transition-colors',
        compact ? 'py-2' : 'px-2 py-2',
        active ? 'border-primary bg-primary/12 ring-1 ring-primary' : 'hover:border-foreground/30 hover:bg-accent/40',
      )}
    >
      {children}
    </button>
  )
}
