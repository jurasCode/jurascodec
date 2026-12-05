// Окно «Студия Shorts» (⌥V), этап 1: ролики-фрагменты таймлайна, вертикальное превью 9:16 с безопасными зонами
// YouTube Shorts и TikTok, режимы кадра (заполнить / размытый фон / вписать), рендер 1080×1920 одного или всех роликов.

import { useEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import { toast } from 'sonner'
import { Clapperboard, Pause, Play, Plus, Trash2, X } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { player } from '@/engine/player'
import { coverScale, newShort, renderShort, shortFileName, SHORT_H, SHORT_W } from '@/lib/shorts'
import { formatTimecode } from '@/lib/time'
import { cn } from '@/lib/utils'
import { commit, liveUpdate, projectEnd, setCursor, useEditor } from '@/store/editor'
import type { ShortClip } from '@/store/types'

export const useStudio = create<{ open: boolean; sel: string | null }>(() => ({ open: false, sel: null }))
export const toggleStudio = () => useStudio.setState((s) => ({ open: !s.open }))

const NO_SHORTS: ShortClip[] = []
const MODES: { id: ShortClip['mode']; label: string; hint: string }[] = [
  { id: 'fill', label: 'Заполнить', hint: 'Кадр на весь экран, бока обрезаются; «Фокус» — какую часть оставить' },
  { id: 'blur', label: 'Размытый фон', hint: 'Видео целиком посередине, сверху и снизу — его размытая копия' },
  { id: 'fit', label: 'Вписать', hint: 'Видео целиком на чёрном фоне' },
]

function setShorts(label: string | null, fn: (list: ShortClip[]) => ShortClip[]) {
  const recipe = (d: import('@/store/types').Doc) => ({ ...d, shorts: fn(d.shorts ?? []) })
  if (label) commit(label, recipe)
  else liveUpdate(recipe)
}

export function ShortsStudio() {
  const open = useStudio((s) => s.open)
  if (!open) return null
  return <StudioInner />
}

function StudioInner() {
  const shortsLive = useEditor((s) => s.doc.shorts ?? NO_SHORTS)
  const project = useEditor((s) => s.project)
  const cursor = useEditor((s) => s.cursor)
  const playing = useEditor((s) => s.playing)
  const timeSel = useEditor((s) => s.timeSel)
  const regions = useEditor((s) => s.doc.regions)
  const selId = useStudio((s) => s.sel)
  const [safe, setSafe] = useState(true)
  const [quality, setQuality] = useState<'medium' | 'high'>('high')
  const [busy, setBusy] = useState<{ name: string; p: number; i: number; n: number } | null>(null)
  const abort = useRef<AbortController | null>(null)
  const view = useRef<HTMLCanvasElement>(null)
  // во время рендера документ проекта временно подменён — список роликов берётся из снимка
  const keep = useRef(shortsLive)
  if (!busy) keep.current = shortsLive
  const shorts = keep.current
  const c = shorts.find((x) => x.id === selId) ?? shorts[0] ?? null

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !busy) useStudio.setState({ open: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy])

  const upd = (patch: Partial<ShortClip>, label: string | null) => c && setShorts(label, (l) => l.map((x) => (x.id === c.id ? { ...x, ...patch } : x)))

  // ------------------------------------------------------------ добавление роликов
  const add = (items: { start: number; end: number; name?: string }[]) => {
    if (!items.length) return
    const made = items.map((it, i) => ({ ...newShort(it.start, it.end, shorts.length + i + 1), ...(it.name ? { name: it.name } : {}) }))
    setShorts(`Студия: роликов +${made.length}`, (l) => [...l, ...made])
    useStudio.setState({ sel: made[0].id })
    setCursor(made[0].start)
  }
  const addFromSel = () => {
    if (!timeSel || timeSel.end - timeSel.start < 0.5) return toast.info('Выделите отрезок времени на линейке таймлайна')
    add([{ start: timeSel.start, end: timeSel.end }])
  }
  const addFromRegions = () => {
    if (!regions.length) return toast.info('В проекте нет регионов (R на таймлайне)')
    add(regions.map((r) => ({ start: r.start, end: r.end, name: r.label || undefined })))
  }
  const addFromCursor = () => {
    const end = Math.min(projectEnd(), cursor + 30)
    if (end - cursor < 1) return toast.info('Поставьте курсор раньше конца проекта')
    add([{ start: cursor, end }])
  }

  // ------------------------------------------------------------ превью 9:16
  useEffect(() => {
    const cv = view.current
    if (!cv || !c || busy) return
    const H = 720
    const W = Math.round((H * SHORT_W) / SHORT_H)
    cv.width = W
    cv.height = H
    const src = document.createElement('canvas')
    const small = document.createElement('canvas')
    let raf = 0
    const draw = () => {
      const s = useEditor.getState()
      const pw = s.project.width
      const ph = s.project.height
      // кадр проекта в размере, достаточном для увеличения
      const sw = Math.min(1920, Math.round(W * coverScale(pw, ph) * Math.max(1, c.zoom)))
      const sh = Math.round((sw * ph) / pw)
      player.render(src, { size: { w: sw, h: sh } })
      const g = cv.getContext('2d')!
      g.fillStyle = '#000'
      g.fillRect(0, 0, W, H)
      const fitW = W
      const fitH = (W * ph) / pw
      const cover = H / fitH
      g.imageSmoothingQuality = 'high'
      if (c.mode === 'fill') {
        const k = cover * Math.max(1, c.zoom)
        const dw = fitW * k
        const dh = fitH * k
        const maxShift = (dw - W) / 2
        const x = (W - dw) / 2 - Math.max(-1, Math.min(1, c.focus)) * maxShift
        g.drawImage(src, x, (H - dh) / 2, dw, dh)
      } else {
        if (c.mode === 'blur') {
          // размытие для превью: сильное уменьшение и растяжение обратно (в рендере — настоящее размытие)
          const k = cover * 1.05
          const f = Math.max(2, c.blur / 3)
          small.width = Math.max(2, Math.round((fitW * k) / f))
          small.height = Math.max(2, Math.round((fitH * k) / f))
          small.getContext('2d')!.drawImage(src, 0, 0, small.width, small.height)
          g.globalAlpha = 1
          g.drawImage(small, (W - fitW * k) / 2, (H - fitH * k) / 2, fitW * k, fitH * k)
          g.fillStyle = 'rgba(0,0,0,0.25)'
          g.fillRect(0, 0, W, H)
        }
        const z = Math.max(1, c.zoom)
        g.drawImage(src, (W - fitW * z) / 2, (H - fitH * z) / 2, fitW * z, fitH * z)
      }
      if (safe) {
        // безопасные зоны: снизу — подпись и кнопки, справа — лайки и комментарии (Shorts и TikTok)
        g.fillStyle = 'rgba(255,60,60,0.18)'
        g.fillRect(0, H * 0.8, W, H * 0.2)
        g.fillRect(W * 0.85, H * 0.35, W * 0.15, H * 0.45)
        g.fillRect(0, 0, W, H * 0.07)
        g.strokeStyle = 'rgba(255,255,255,0.5)'
        g.setLineDash([4, 4])
        g.strokeRect(W * 0.06, H * 0.07, W * 0.79, H * 0.73)
        g.setLineDash([])
        g.fillStyle = 'rgba(255,255,255,0.8)'
        g.font = '11px system-ui'
        g.fillText('подпись и кнопки', 8, H * 0.8 + 16)
      }
    }
    const run = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(draw)
    }
    run()
    const un = useEditor.subscribe((s, p) => {
      if (s.cursor !== p.cursor || s.doc !== p.doc || s.media !== p.media) run()
      // воспроизведение ролика останавливается в его конце
      if (s.playing && s.cursor >= c.end) {
        player.stop()
        setCursor(c.start)
      }
    })
    return () => {
      un()
      cancelAnimationFrame(raf)
    }
  }, [c, safe, busy])

  // ------------------------------------------------------------ рендер
  const render = async (list: ShortClip[]) => {
    if (!list.length) return
    const { open } = await import('@tauri-apps/plugin-dialog')
    const dir = await open({ directory: true, title: 'Папка для роликов Shorts' })
    if (typeof dir !== 'string') return
    abort.current = new AbortController()
    try {
      for (let i = 0; i < list.length; i++) {
        const x = list[i]
        setBusy({ name: x.name, p: 0, i, n: list.length })
        await renderShort(x, `${dir}/${shortFileName(x)}`, quality, (p) => setBusy({ name: x.name, p, i, n: list.length }), abort.current.signal)
      }
      toast.success(list.length === 1 ? `Ролик готов: ${shortFileName(list[0])}` : `Готово роликов: ${list.length}`, { description: dir })
    } catch (err) {
      if (!abort.current?.signal.aborted) toast.error(`Рендер Shorts: ${String(err)}`)
    } finally {
      setBusy(null)
      abort.current = null
    }
  }

  const len = c ? c.end - c.start : 0
  const fps = project.fps

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background text-xs">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <Clapperboard className="size-4 text-primary" />
        <span className="text-sm font-semibold">Студия Shorts</span>
        <span className="text-muted-foreground">вертикальные ролики 1080×1920 из таймлайна</span>
        <button className="ml-auto rounded p-1.5 hover:bg-accent disabled:opacity-40" disabled={!!busy} title="Закрыть (Esc)" onClick={() => useStudio.setState({ open: false })}>
          <X className="size-4" />
        </button>
      </div>
      <div className="flex min-h-0 flex-1">
        {/* ролики */}
        <div className="flex w-64 shrink-0 flex-col border-r">
          <div className="space-y-1 border-b p-2">
            <AddBtn onClick={addFromSel} title="Отрезок, выделенный на линейке таймлайна">Из выделения</AddBtn>
            <AddBtn onClick={addFromRegions} title="По ролику на каждый регион проекта">Из регионов</AddBtn>
            <AddBtn onClick={addFromCursor} title="30 секунд от курсора">30 с от курсора</AddBtn>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {shorts.map((x) => (
              <button
                key={x.id}
                className={cn('block w-full border-b px-3 py-2 text-left hover:bg-accent', x.id === c?.id && 'bg-primary/15')}
                onClick={() => {
                  useStudio.setState({ sel: x.id })
                  setCursor(x.start)
                }}
              >
                <div className="truncate font-medium">{x.name}</div>
                <div className="font-tc text-[10px] text-muted-foreground">
                  {formatTimecode(x.start, fps)} · {(x.end - x.start).toFixed(1)} с · {MODES.find((m) => m.id === x.mode)?.label}
                </div>
              </button>
            ))}
            {!shorts.length && <div className="p-3 leading-relaxed text-muted-foreground">Роликов пока нет. Выделите отрезок на таймлайне или расставьте регионы и добавьте их сюда.</div>}
          </div>
        </div>

        {/* превью */}
        <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 bg-black/40 p-3">
          {c ? (
            <>
              <canvas ref={view} className="max-h-[calc(100%-70px)] rounded-md shadow-lg" style={{ aspectRatio: '9 / 16' }} />
              <div className="flex w-[360px] items-center gap-2">
                <button
                  className="rounded p-1.5 hover:bg-accent"
                  title="Воспроизвести ролик"
                  onClick={() => {
                    if (playing) return player.stop()
                    if (cursor < c.start || cursor >= c.end - 0.05) setCursor(c.start)
                    player.play()
                  }}
                >
                  {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                </button>
                <Slider min={c.start} max={c.end} step={1 / fps} value={[Math.min(c.end, Math.max(c.start, cursor))]} onValueChange={([v]) => setCursor(v)} className="flex-1" />
                <span className="font-tc w-24 text-right text-[10px] text-muted-foreground">
                  {formatTimecode(Math.max(0, cursor - c.start), fps)}
                </span>
              </div>
            </>
          ) : (
            <div className="text-muted-foreground">Добавьте ролик слева</div>
          )}
        </div>

        {/* настройки */}
        <div className={cn('w-72 shrink-0 space-y-3 overflow-y-auto border-l p-3', !c && 'pointer-events-none opacity-40')}>
          {c && (
            <>
              <Field label="Название (имя файла)">
                <input className="h-7 w-full rounded border bg-background px-2" value={c.name} onChange={(e) => upd({ name: e.target.value }, null)} onBlur={() => upd({}, 'Студия: название')} />
              </Field>
              <Field label={`Отрезок: ${len.toFixed(1)} с${len > 180 ? ' — длиннее 3 мин (лимит Shorts)' : ''}`}>
                <div className="grid grid-cols-2 gap-1">
                  <button className="rounded border px-2 py-1 hover:bg-accent" title="Начало ролика = курсор" onClick={() => cursor < c.end - 0.5 && upd({ start: cursor }, 'Студия: начало')}>
                    Начало: {formatTimecode(c.start, fps)}
                  </button>
                  <button className="rounded border px-2 py-1 hover:bg-accent" title="Конец ролика = курсор" onClick={() => cursor > c.start + 0.5 && upd({ end: cursor }, 'Студия: конец')}>
                    Конец: {formatTimecode(c.end, fps)}
                  </button>
                </div>
                <div className="mt-1 text-[10px] text-muted-foreground">Поставьте курсор и нажмите — граница встанет туда</div>
              </Field>
              <Field label="Кадр">
                <div className="flex gap-0.5 rounded-md bg-muted p-0.5">
                  {MODES.map((m) => (
                    <button key={m.id} title={m.hint} className={cn('flex-1 rounded px-1 py-1', c.mode === m.id ? 'bg-background shadow-sm' : 'text-muted-foreground')} onClick={() => upd({ mode: m.id }, 'Студия: режим кадра')}>
                      {m.label}
                    </button>
                  ))}
                </div>
              </Field>
              {c.mode === 'fill' && (
                <Field label={`Фокус: ${c.focus < -0.05 ? 'левее' : c.focus > 0.05 ? 'правее' : 'центр'}`}>
                  <Slider min={-1} max={1} step={0.01} value={[c.focus]} onValueChange={([v]) => upd({ focus: v }, null)} onValueCommit={() => upd({}, 'Студия: фокус')} />
                </Field>
              )}
              <Field label={`Увеличение: ${Math.round(c.zoom * 100)}%`}>
                <Slider min={1} max={2.5} step={0.01} value={[c.zoom]} onValueChange={([v]) => upd({ zoom: v }, null)} onValueCommit={() => upd({}, 'Студия: увеличение')} />
              </Field>
              {c.mode === 'blur' && (
                <Field label={`Размытие фона: ${Math.round(c.blur)}`}>
                  <Slider min={4} max={40} step={1} value={[c.blur]} onValueChange={([v]) => upd({ blur: v }, null)} onValueCommit={() => upd({}, 'Студия: размытие')} />
                </Field>
              )}
              <label className="flex items-center gap-2">
                <input type="checkbox" className="accent-primary" checked={safe} onChange={(e) => setSafe(e.target.checked)} />
                Безопасные зоны Shorts / TikTok
              </label>
              <button
                className="flex w-full items-center justify-center gap-1 rounded border border-destructive/50 px-2 py-1 text-destructive hover:bg-destructive/10"
                onClick={() => setShorts('Студия: удалить ролик', (l) => l.filter((x) => x.id !== c.id))}
              >
                <Trash2 className="size-3.5" /> Удалить ролик
              </button>
            </>
          )}
          <div className="space-y-2 border-t pt-3">
            <div className="font-medium">Рендер 1080×1920</div>
            <select className="h-7 w-full rounded border bg-background px-1" value={quality} onChange={(e) => setQuality(e.target.value as 'medium' | 'high')}>
              <option value="high">Высокое качество</option>
              <option value="medium">Среднее (файл меньше)</option>
            </select>
            {busy ? (
              <div className="space-y-1">
                <div className="truncate text-[11px]">
                  {busy.n > 1 ? `${busy.i + 1}/${busy.n}: ` : ''}
                  {busy.name} — {Math.round(busy.p * 100)}%
                </div>
                <div className="h-1.5 overflow-hidden rounded bg-muted">
                  <div className="h-full bg-primary" style={{ width: `${((busy.i + busy.p) / busy.n) * 100}%` }} />
                </div>
                <button className="w-full rounded border px-2 py-1 hover:bg-accent" onClick={() => abort.current?.abort()}>
                  Отмена
                </button>
              </div>
            ) : (
              <>
                <button className="w-full rounded bg-primary px-2 py-1.5 font-medium text-primary-foreground hover:opacity-90 disabled:opacity-40" disabled={!c} onClick={() => c && render([c])}>
                  Рендер ролика
                </button>
                <button className="w-full rounded border px-2 py-1.5 hover:bg-accent disabled:opacity-40" disabled={shorts.length < 2} onClick={() => render(shorts)}>
                  Рендер всех ({shorts.length})
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function AddBtn({ children, onClick, title }: { children: React.ReactNode; onClick: () => void; title: string }) {
  return (
    <button className="flex w-full items-center gap-1.5 rounded border px-2 py-1 hover:bg-accent" title={title} onClick={onClick}>
      <Plus className="size-3.5" /> {children}
    </button>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-[10px] text-muted-foreground">{label}</div>
      {children}
    </div>
  )
}
