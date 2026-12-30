import { useEffect, useRef, useState } from 'react'
import { Cpu, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { getSetting, setSetting, type RenderPreset } from '@/lib/settings'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { defaultRange, exportJurasCodec, exportProject, PRESETS, supportedPresets, videoBitrate, type ExportPreset, type ExportQuality } from '@/engine/export'
import { formatTimecode } from '@/lib/time'
import { batchPaths } from '@/lib/saveFile'
import { cn } from '@/lib/utils'
import { importPaths } from '@/engine/media'
import { addRenderedTrack, projectEnd, useEditor } from '@/store/editor'

const QUALITY_LABEL: Record<ExportQuality, string> = {
  low: 'Низкое',
  medium: 'Среднее',
  high: 'Высокое',
  'very-high': 'Очень высокое',
}

const CARDS: Record<ExportPreset, { title: string; sub: string }> = {
  jurascodec: { title: 'JurasCodec', sub: 'MP4 · HEVC' },
  h264: { title: 'H.264', sub: 'MP4 · совместимость' },
  hevc: { title: 'HEVC', sub: 'MP4 · под заданный размер' },
  prores: { title: 'ProRes 422', sub: 'MOV · для монтажа' },
  proreshq: { title: 'ProRes HQ', sub: 'MOV · мастер-копия' },
  av1: { title: 'AV1', sub: 'MP4 · макс. сжатие' },
  vp9: { title: 'VP9', sub: 'WebM · для веба' },
}


const nowMs = () => performance.now()

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <span className="pt-2 text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </>
  )
}

/** «Рендер как…» — экспорт проекта или выделения в видеофайл. */
export function ExportDialog() {
  const open = useEditor((s) => s.renderOpen)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={(v) => !busy && useEditor.setState({ renderOpen: v })}>
      <DialogContent className="max-h-[94vh] gap-0 overflow-y-auto p-0 sm:max-w-[560px]">
        {/* форма монтируется при каждом открытии и берёт актуальные имя проекта и выделение */}
        <ExportForm busy={busy} setBusy={setBusy} />
      </DialogContent>
    </Dialog>
  )
}

function ExportForm({ busy, setBusy }: { busy: boolean; setBusy: (b: boolean) => void }) {
  const project = useEditor((s) => s.project)
  const hasSel = useEditor((s) => !!s.timeSel)
  const [name, setName] = useState(() => useEditor.getState().project.name)
  const [preset, setPreset] = useState<ExportPreset>('jurascodec')
  const [quality, setQuality] = useState<ExportQuality>('high')
  const [scale, setScale] = useState('1')
  const [range, setRange] = useState<'all' | 'sel' | 'regions'>(() => (useEditor.getState().timeSel ? 'sel' : 'all'))
  const regions = useEditor((s) => s.doc.regions)
  const [audio, setAudio] = useState(true)
  const [toTrack,setToTrack]=useState(()=>useEditor.getState().renderToTrack)
  const [hdr, setHdr] = useState(false)
  const hasHdr = useEditor((s) => s.media.some((m) => m.hdr))
  const hdrOk = preset === 'jurascodec' || preset === 'hevc'
  const [support, setSupport] = useState<Record<ExportPreset, boolean> | null>(null)
  const [progress, setProgress] = useState({ p: 0, frame: 0, total: 0, eta: '' })
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    let alive = true
    void supportedPresets().then((s) => {
      if (!alive) return
      setSupport(s)
      setPreset((p) => (s[p] ? p : ((Object.keys(s) as ExportPreset[]).find((k) => s[k]) ?? p)))
    })
    return () => {
      alive = false
    }
  }, [])

  const r = range === 'sel' ? defaultRange() : { start: 0, end: projectEnd() }
  const regionList = [...regions].sort((a, b) => a.start - b.start).filter((g) => g.end > g.start)
  const dur = range === 'regions' ? regionList.reduce((a, g) => a + g.end - g.start, 0) : Math.max(0, r.end - r.start)
  const k = +scale
  const outW = Math.round((project.width * k) / 2) * 2
  const outH = Math.round((project.height * k) / 2) * 2
  const mbps = videoBitrate(preset, quality, outW, outH, project.fps) / 1e6
  const estMB = ((mbps + (audio ? 0.25 : 0)) * dur) / 8
  const ext = PRESETS[preset].ext

  const run = async () => {
    if (abort.current) return
    const initial = useEditor.getState()
    const checkProject = () => {
      const next = useEditor.getState()
      if (next.sessionId !== initial.sessionId || initial.doc !== next.doc) throw new Error('Проект изменился во время экспорта')
    }
    if (dur <= 0) return toast.error('Нечего рендерить: таймлайн пуст')
    setBusy(true)
    abort.current = new AbortController()
    const t0 = nowMs()
    const opts = {
      preset,
      quality,
      scale: k,
      range: r,
      audio,
      hdr: hdr && hdrOk ? ('hlg' as const) : undefined,
      signal: abort.current.signal,
      onProgress: (p: number, frame: number, total: number) => {
        const el = (nowMs() - t0) / 1000
        const eta = p > 0.02 ? Math.max(0, el / p - el) : NaN
        setProgress({ p, frame, total, eta: Number.isFinite(eta) ? `${Math.ceil(eta)} с` : '…' })
      },
    }
    try {
      if (range === 'regions') {
        // каждый регион — отдельный файл в выбранной папке: «Имя — Регион.ext»
        const { open } = await import('@tauri-apps/plugin-dialog')
        const dir = await open({ directory: true, title: 'Папка для файлов регионов' })
        if (typeof dir !== 'string') return
        const safe = (x: string) => x.replace(/[\\/:*?"<>|]/g, '_').trim()
        const names = regionList.map((g, i) => `${safe(name || 'render')} — ${safe(g.label || '') || 'Регион ' + (i + 1)}.${ext}`)
        const paths = await batchPaths(dir, names, opts.signal)
        let done = 0
        for (const [i, g] of regionList.entries()) {
          if (abort.current.signal.aborted) throw new DOMException('Отменено', 'AbortError')
          checkProject()
          const file = paths[i]
          const part = g.end - g.start
          const o = {
            ...opts,
            exclusive: true,
            range: { start: g.start, end: g.end },
            onProgress: (p: number, frame: number, total: number) => opts.onProgress((done + p * part) / dur, frame, total),
          }
          if (PRESETS[preset].native) await exportJurasCodec(o, file)
          else await exportProject(o, file)
          done += part
        }
        const secs = ((nowMs() - t0) / 1000).toFixed(1)
        notifyRendered(`Регионы: ${regionList.length} файлов за ${secs} с`, dir)
        useEditor.setState({ renderOpen: false })
        return
      }
      // рендер пишет сразу в файл: путь выбирается до начала
      const { save } = await import('@tauri-apps/plugin-dialog')
      const path = await save({ defaultPath: `${name || 'render'}.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
      if (!path) return
      checkProject()
      if (PRESETS[preset].native) {
        const res = await exportJurasCodec(opts, path)
        const secs = (nowMs() - t0) / 1000
        notifyRendered(`${CARDS[preset].title}: готово за ${secs.toFixed(1)} с — ${(res.bytes / 1048576).toFixed(1)} МБ, ${(res.frames / secs).toFixed(0)} кадр/с`, path)
      } else {
        const bytes = await exportProject(opts, path)
        const secs = ((nowMs() - t0) / 1000).toFixed(1)
        notifyRendered(`Готово за ${secs} с — ${(bytes / 1048576).toFixed(1)} МБ`, path)
      }
      if(toTrack) {
        checkProject()
        const [id]=await importPaths([path])
        checkProject()
        if(!id || !addRenderedTrack(id,r.start,r.end-r.start))toast.warning('Видео сохранено, но импорт на дорожку не удался')
        else if(useEditor.getState().media.find(m=>m.id===id)?.hasAudio)toast.info('Микс на новой дорожке выключен, чтобы звук не дублировался')
      }
      useEditor.setState({ renderOpen: false,renderToTrack:false })
    } catch (e) {
      if ((e as Error).name === 'AbortError') toast.info('Рендер отменён')
      else toast.error(`Ошибка рендера: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      abort.current = null
      setBusy(false)
      setProgress({ p: 0, frame: 0, total: 0, eta: '' })
    }
  }

  return (
    <>
        <DialogHeader className="border-b px-5 pt-4 pb-3">
          <DialogTitle>{toTrack && range!=='regions'?'Рендер на новую дорожку':'Экспорт видео'}</DialogTitle>
          <DialogDescription className="text-xs">
            Проект {project.width}×{project.height}, {project.fps.toFixed(3).replace('.', ',')} к/с
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 px-5 py-4">
          {/* формат — карточки */}
          <button
            disabled={busy}
            onClick={() => setPreset('jurascodec')}
            className={cn(
              'flex w-full items-start gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors',
              preset === 'jurascodec' ? 'border-emerald-400 bg-emerald-400/10 ring-1 ring-emerald-400' : 'hover:border-foreground/30 hover:bg-accent/40',
            )}
          >
            <img src="/favicon.png" alt="" className="mt-0.5 size-8 rounded-md" draggable={false} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-sm font-semibold">
                JurasCodec
                <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-emerald-300">HEVC · MP4</span>
                <Zap className="ml-auto size-3.5 text-amber-400" aria-label="быстро" />
              </div>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
                Аппаратное кодирование с адаптивным качеством. Для подходящих фрагментов без обработки кадры читаются прямо из исходника.
              </p>
            </div>
          </button>
          <div className="grid grid-cols-3 gap-2">
            {(Object.keys(PRESETS) as ExportPreset[]).filter((p) => p !== 'jurascodec').map((p) => {
              const ok = support ? support[p] : true
              const active = preset === p
              return (
                <button
                  key={p}
                  disabled={!ok || busy}
                  onClick={() => setPreset(p)}
                  title={ok ? PRESETS[p].label : 'Этот движок не умеет кодировать формат'}
                  className={cn(
                    'relative flex flex-col items-start gap-0.5 rounded-lg border px-2.5 py-2 text-left transition-colors',
                    active ? 'border-primary bg-primary/12 ring-1 ring-primary' : 'border-border hover:border-foreground/30 hover:bg-accent/40',
                    !ok && 'cursor-not-allowed opacity-40 hover:border-border hover:bg-transparent',
                  )}
                >
                  <span className="flex w-full items-center gap-1 text-sm font-semibold">
                    {CARDS[p].title}
                    {PRESETS[p].hw ? (
                      <Zap className="ml-auto size-3 text-amber-400" aria-label="аппаратно" />
                    ) : (
                      <Cpu className="ml-auto size-3 text-muted-foreground" aria-label="процессор" />
                    )}
                  </span>
                  <span className="text-[10.5px] leading-tight text-muted-foreground">{ok ? CARDS[p].sub : 'недоступно'}</span>
                </button>
              )
            })}
          </div>

          <div className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-2.5 text-xs">
            <Row label="Мои пресеты">
              <MyPresets
                busy={busy}
                current={{ preset, quality, scale, audio }}
                apply={(p) => {
                  if (p.preset in PRESETS) setPreset(p.preset as ExportPreset)
                  setQuality(p.quality as ExportQuality)
                  setScale(p.scale)
                  setAudio(p.audio)
                }}
              />
            </Row>
            <Row label="Имя файла">
              <div className="flex items-center gap-1.5">
                <Input value={name} disabled={busy} onChange={(e) => setName(e.target.value)} className="h-8" />
                <span className="shrink-0 text-muted-foreground">.{ext}</span>
              </div>
            </Row>

            <Row label="Качество">
              <div className="grid grid-cols-2 gap-2">
                <Select value={quality} disabled={busy || preset.startsWith('prores')} onValueChange={(v) => setQuality(v as ExportQuality)}>
                  <SelectTrigger className="h-8 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(QUALITY_LABEL) as ExportQuality[]).map((q) => (
                      <SelectItem key={q} value={q}>
                        {QUALITY_LABEL[q]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={scale} disabled={busy} onValueChange={setScale}>
                  <SelectTrigger className="h-8 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {['1', '0.5', '0.25'].map((s) => (
                      <SelectItem key={s} value={s}>
                        {Math.round(project.width * +s)}×{Math.round(project.height * +s)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </Row>

            <Row label="Диапазон">
              <div className="grid grid-cols-3 gap-1 rounded-md bg-muted p-0.5">
                {(['all', 'sel', 'regions'] as const).map((v) => (
                  <button
                    key={v}
                    title={v === 'regions' ? 'Каждый регион проекта — отдельный файл' : undefined}
                    disabled={busy || (v === 'sel' && !hasSel) || (v === 'regions' && !regionList.length)}
                    onClick={() => setRange(v)}
                    className={cn(
                      'h-7 rounded-[5px] text-xs transition-colors disabled:opacity-40',
                      range === v ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {v === 'all' ? 'Весь проект' : v === 'sel' ? 'Выделение / цикл' : `Регионы (${regionList.length})`}
                  </button>
                ))}
              </div>
            </Row>

            {hdrOk && (
              <Row label="HDR">
                <label className="flex h-8 items-center gap-2" title="HEVC Main10, BT.2020 HLG. HDR-клипы без эффектов и титров идут в файл без потерь яркости; остальное переводится в HDR как обычная картинка">
                  <input type="checkbox" className="accent-primary" checked={hdr} disabled={busy} onChange={(e) => setHdr(e.target.checked)} />
                  10 бит HLG{hasHdr ? ' (в проекте есть HDR-видео)' : ''}
                </label>
              </Row>
            )}
            <Row label="Монтаж">
              <label className="flex items-center gap-2" title="Оригиналы остаются на месте. Дорожка готового микса добавляется с выключенным звуком.">
                <input type="checkbox" className="accent-primary" checked={range!=='regions'&&toTrack} disabled={busy||range==='regions'} onChange={ev=>setToTrack(ev.target.checked)}/>
                Добавить результат на новую дорожку
              </label>
            </Row>
            <Row label="Звук">
              <label className="flex h-8 items-center gap-2">
                <input type="checkbox" className="accent-primary" checked={audio} disabled={busy} onChange={(e) => setAudio(e.target.checked)} />
                Включить аудио ({preset === 'vp9' ? 'Opus' : preset.startsWith('prores') ? 'PCM 24 бит' : 'AAC'}, стерео)
              </label>
            </Row>
          </div>

          <div className="flex items-center justify-between rounded-md border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
            <span className="font-tc text-foreground/85">{formatTimecode(dur, project.fps)}</span>
            <span>{Math.round(dur * project.fps)} кадров</span>
            <span>
              {outW}×{outH}
            </span>
            <span>{mbps.toFixed(1).replace(".", ",")} Мбит/с · ≈ {estMB < 1 ? estMB.toFixed(2) : estMB.toFixed(0)} МБ</span>
          </div>

          {busy && (
            <div className="space-y-1.5">
              <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full bg-primary transition-[width]" style={{ width: `${progress.p * 100}%` }} />
              </div>
              <div className="flex justify-between text-[11px] text-muted-foreground tabular">
                <span>
                  Кадр {progress.frame} из {progress.total} · {Math.round(progress.p * 100)}%
                </span>
                <span>Осталось ≈ {progress.eta}</span>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="mx-0 mb-0 rounded-b-xl border-t px-5 py-3">
          {busy ? (
            <Button variant="destructive" onClick={() => abort.current?.abort()}>
              Отменить
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => useEditor.setState({ renderOpen: false })}>
                Закрыть
              </Button>
              <Button onClick={run} disabled={dur <= 0}>
                Рендер
              </Button>
            </>
          )}
        </DialogFooter>
    </>
  )
}

/** Уведомление о готовом рендере: щелчок по нему открывает папку с видео в Finder (файл выделен). */
function notifyRendered(title: string, path: string) {
  const reveal = () => import('@tauri-apps/api/core').then(({ invoke }) => invoke('reveal_in_finder', { path })).catch(() => {})
  toast.success(
    <button className="w-full cursor-pointer text-left" onClick={reveal} title="Показать в Finder">
      <div>{title}</div>
      <div className="mt-0.5 truncate text-[11px] font-normal opacity-70">{path}</div>
      <div className="mt-0.5 text-[11px] font-normal text-primary">Щёлкните, чтобы открыть папку</div>
    </button>,
    { duration: 12000, action: { label: 'Показать', onClick: reveal } },
  )
}

/** Свои пресеты рендера: выбрать сохранённые настройки, сохранить текущие, удалить. */
function MyPresets({
  busy,
  current,
  apply,
}: {
  busy: boolean
  current: { preset: string; quality: string; scale: string; audio: boolean }
  apply: (p: RenderPreset) => void
}) {
  const [list, setList] = useState<RenderPreset[]>(() => getSetting('renderPresets') ?? [])
  const [sel, setSel] = useState('')
  const store = (next: RenderPreset[]) => {
    setList(next)
    setSetting('renderPresets', next)
  }
  // окно ввода имени — прямо в строке (системные диалоги prompt в окне программы недоступны)
  const [naming, setNaming] = useState<string | null>(null)
  const save = () => {
    const name = (naming ?? '').trim()
    if (!name) return
    store([...list.filter((p) => p.name !== name), { name, ...current }])
    setSel(name)
    setNaming(null)
    toast.success(`Пресет «${name}» сохранён`)
  }
  if (naming !== null)
    return (
      <div className="flex items-center gap-1.5">
        <Input
          autoFocus
          className="h-8"
          value={naming}
          placeholder="Название пресета"
          onChange={(e) => setNaming(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') save()
            if (e.key === 'Escape') setNaming(null)
          }}
        />
        <Button size="sm" onClick={save}>
          OK
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setNaming(null)}>
          Отмена
        </Button>
      </div>
    )
  return (
    <div className="flex items-center gap-1.5">
      <Select
        value={sel}
        disabled={busy || !list.length}
        onValueChange={(v) => {
          setSel(v)
          const p = list.find((x) => x.name === v)
          if (p) apply(p)
        }}
      >
        <SelectTrigger className="h-8 flex-1">
          <SelectValue placeholder={list.length ? 'Выбрать…' : 'Пока нет — сохраните текущие настройки'} />
        </SelectTrigger>
        <SelectContent>
          {list.map((p) => (
            <SelectItem key={p.name} value={p.name}>
              {p.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => setNaming(`${CARDS[current.preset as ExportPreset]?.title ?? current.preset} — ${current.quality}`)}
      >
        Сохранить
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || !sel}
        onClick={() => {
          store(list.filter((p) => p.name !== sel))
          setSel('')
        }}
      >
        Удалить
      </Button>
    </div>
  )
}
