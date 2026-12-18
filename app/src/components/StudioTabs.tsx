// Панели инструментов Студии Shorts (в духе CapCut): крупные плитки, минимум настроек, всё по одной кнопке.
// Кадр (слежение за лицом), Текст (субтитры с подсветкой слова), Реклама (готовые макеты), Публикация.

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Bot, Captions, ChevronDown, Copy, ExternalLink, Film, FolderOpen, ImagePlus, Loader2, LogIn, LogOut, Megaphone, Mic, RefreshCw, Sparkles, Trash2, Upload, Volume2 } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { BANNER_LAYOUTS, GEMINI_VOICES, GPT_VOICES, aiKeySet, aiKeyStatus, analyzeTrack, geminiKeySet, geminiKeyStatus, genAdImage, genAdText, genAdVideo, genVoice, newBanner, subGen, SUB_STYLES, transcribeShort } from '@/lib/shorts'
import { exportShorts, reveal, updShort, useStudio } from '@/lib/studio'
import { getSetting, setSetting } from '@/lib/settings'
import { drawTitle } from '@/lib/titles'
import { cn } from '@/lib/utils'
import { player } from '@/engine/player'
import { mediaById, setCursor, useEditor } from '@/store/editor'
import type { AiProvider, BannerLayout, ShortBanner, ShortClip, SubStyleId } from '@/store/types'

type Upd = (patch: Partial<ShortClip>, label: string | null) => void

const input = 'h-9 w-full rounded-lg border border-white/10 bg-white/5 px-3 text-[13px] outline-none placeholder:text-zinc-500 focus:border-cyan-400/60'
const ghost = 'flex items-center justify-center gap-1.5 rounded-lg bg-white/5 px-3 py-2 hover:bg-white/10 disabled:opacity-40'
const hero = 'flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-fuchsia-500 px-4 py-3 text-[14px] font-semibold text-white shadow-lg shadow-fuchsia-500/20 hover:brightness-110 disabled:opacity-50'

export function PanelTitle({ children }: { children: React.ReactNode }) {
  return <div className="mb-3 text-[15px] font-semibold">{children}</div>
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="text-[11px] font-medium uppercase tracking-wide text-zinc-500">{title}</div>
      {children}
    </div>
  )
}

function Toggle({ on, onChange, label, hint, busy }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; busy?: boolean }) {
  return (
    <button className="flex w-full items-center gap-3 rounded-xl bg-white/5 px-3 py-2.5 text-left hover:bg-white/10" onClick={() => onChange(!on)}>
      <div className="min-w-0 flex-1">
        <div className="font-medium">{label}</div>
        {hint && <div className="text-[11px] text-zinc-400">{hint}</div>}
      </div>
      {busy ? (
        <Loader2 className="size-5 animate-spin text-cyan-400" />
      ) : (
        <span className={cn('relative h-6 w-11 shrink-0 rounded-full transition-colors', on ? 'bg-cyan-500' : 'bg-zinc-600')}>
          <span className={cn('absolute top-0.5 size-5 rounded-full bg-white transition-all', on ? 'left-[22px]' : 'left-0.5')} />
        </span>
      )}
    </button>
  )
}

function Chips<T extends string | number>({ items, value, onChange }: { items: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex gap-1">
      {items.map((x) => (
        <button key={String(x.id)} className={cn('flex-1 rounded-lg px-2 py-1.5', value === x.id ? 'bg-white text-black' : 'bg-white/5 hover:bg-white/10')} onClick={() => onChange(x.id)}>
          {x.label}
        </button>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- Кадр

const MODE_TILES: { id: ShortClip['mode']; label: string }[] = [
  { id: 'fill', label: 'Заполнить' },
  { id: 'blur', label: 'Размытый фон' },
  { id: 'fit', label: 'Целиком' },
]

function ModePic({ id }: { id: ShortClip['mode'] }) {
  return (
    <div className="relative mx-auto h-16 w-9 overflow-hidden rounded-md bg-black ring-1 ring-white/20">
      {id === 'fill' && <div className="absolute inset-y-0 -left-4 -right-4 bg-gradient-to-br from-amber-400 to-rose-500" />}
      {id === 'blur' && <div className="absolute inset-0 bg-gradient-to-br from-amber-400/50 to-rose-500/50 blur-[2px]" />}
      {id !== 'fill' && <div className="absolute inset-x-0 top-1/2 h-5 -translate-y-1/2 bg-gradient-to-br from-amber-400 to-rose-500" />}
    </div>
  )
}

export function FramePanel({ c, upd }: { c: ShortClip; upd: Upd }) {
  const [p, setP] = useState<number | null>(null)
  const follow = async (on: boolean) => {
    if (!on) return upd({ track: undefined }, 'Студия: без слежения')
    setP(0)
    try {
      const track = await analyzeTrack(c, setP)
      if (!track.length) toast.info('Лиц и заметных объектов не найдено')
      else upd({ track }, 'Студия: слежение за лицом')
    } catch (err) {
      toast.error(`Слежение: ${String(err)}`)
    } finally {
      setP(null)
    }
  }
  return (
    <div className="space-y-5">
      <PanelTitle>Кадр</PanelTitle>
      <div className="grid grid-cols-3 gap-2">
        {MODE_TILES.map((m) => (
          <button key={m.id} className={cn('space-y-1.5 rounded-xl p-2 ring-2', c.mode === m.id ? 'bg-white/10 ring-cyan-400' : 'bg-white/5 ring-transparent hover:bg-white/10')} onClick={() => upd({ mode: m.id }, 'Студия: кадр')}>
            <ModePic id={m.id} />
            <div className="text-[12px]">{m.label}</div>
          </button>
        ))}
      </div>
      {c.mode === 'fill' && (
        <Toggle on={!!c.track?.length} busy={p !== null} onChange={follow} label="Следить за лицом" hint={p !== null ? `Ищу лицо… ${Math.round(p * 100)}%` : 'Кадр сам двигается за говорящим'} />
      )}
      {c.mode === 'fill' && !c.track?.length && (
        <Section title="Что оставить в кадре">
          <Slider min={-1} max={1} step={0.01} value={[c.focus]} onValueChange={([v]) => upd({ focus: v }, null)} onValueCommit={() => upd({}, 'Студия: фокус')} />
          <div className="flex justify-between text-[11px] text-zinc-500">
            <span>левее</span>
            <span>центр</span>
            <span>правее</span>
          </div>
        </Section>
      )}
      <Section title={`Приблизить: ${Math.round(c.zoom * 100)}%`}>
        <Slider min={1} max={2.5} step={0.01} value={[c.zoom]} onValueChange={([v]) => upd({ zoom: v }, null)} onValueCommit={() => upd({}, 'Студия: увеличение')} />
      </Section>
      {c.mode === 'blur' && (
        <Section title="Размытие фона">
          <Slider min={4} max={40} step={1} value={[c.blur]} onValueChange={([v]) => upd({ blur: v }, null)} onValueCommit={() => upd({}, 'Студия: размытие')} />
        </Section>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- Текст (субтитры)

/** Образец шаблона: живая отрисовка тем же кодом, что и рендер; подсвеченное слово бегает. */
function StyleSample({ id }: { id: SubStyleId }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current!
    const W = 150
    const H = 64
    cv.width = W * 2
    cv.height = H * 2
    const g = cv.getContext('2d')!
    let raf = 0
    const t0 = performance.now()
    const draw = () => {
      const t = ((performance.now() - t0) / 1000) % 1.8
      g.setTransform(2, 0, 0, 2, 0, 0)
      const grad = g.createLinearGradient(0, 0, W, H)
      grad.addColorStop(0, '#3f3f46')
      grad.addColorStop(1, '#18181b')
      g.fillStyle = grad
      g.fillRect(0, 0, W, H)
      const word = id === 'word'
      const text = word ? ['Это', 'твой', 'ролик'][Math.floor(t / 0.6)] : 'Это твой ролик'
      g.textBaseline = 'middle'
      const gen = subGen(id, text, word ? undefined : [0, 0.6, 1.2], { y: 0.5, size: word ? 4 : 5.4 })
      drawTitle(g, gen, W, H, word ? t % 0.6 : t)
      raf = requestAnimationFrame(draw)
    }
    draw()
    return () => cancelAnimationFrame(raf)
  }, [id])
  return <canvas ref={ref} className="h-16 w-full rounded-lg" />
}

export function TextPanel({ c, upd }: { c: ShortClip; upd: Upd }) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      const r = await transcribeShort(c, new AbortController().signal)
      if (!r.phrases.length) toast.info('В ролике не слышно речи')
      else upd({ subs: r.phrases }, 'Студия: субтитры')
    } catch (err) {
      toast.error(`Субтитры: ${String(err)}`)
    } finally {
      setBusy(false)
    }
  }
  const subs = c.subs ?? []
  const style = c.subStyle ?? 'yellow'
  const look = c.subLook ?? { y: 0.68, size: 1 }
  if (!subs.length)
    return (
      <div className="space-y-4">
        <PanelTitle>Текст</PanelTitle>
        <div className="space-y-3 rounded-2xl bg-white/5 p-5 text-center">
          <Captions className="mx-auto size-10 text-cyan-400" />
          <div className="text-[14px] font-medium">Субтитры из речи</div>
          <div className="text-[12px] text-zinc-400">Распознаю, что говорят в ролике, и подсвечу каждое слово в момент, когда его произносят. Работает на этом Mac, без интернета.</div>
          <button className={hero} disabled={busy} onClick={run}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            {busy ? 'Слушаю…' : 'Создать субтитры'}
          </button>
        </div>
      </div>
    )
  const setText = (i: number, text: string, label: string | null) => upd({ subs: subs.map((x, j) => (j === i ? { ...x, text } : x)) }, label)
  return (
    <div className="space-y-5">
      <PanelTitle>Текст</PanelTitle>
      <Section title="Стиль">
        <div className="grid grid-cols-2 gap-2">
          {SUB_STYLES.map((s) => (
            <button key={s.id} className={cn('space-y-1 rounded-xl p-1 ring-2', style === s.id ? 'ring-cyan-400' : 'ring-transparent hover:ring-white/20')} onClick={() => upd({ subStyle: s.id }, 'Студия: стиль субтитров')}>
              <StyleSample id={s.id} />
              <div className="text-[12px]">{s.label}</div>
            </button>
          ))}
        </div>
      </Section>
      <Section title={`Размер: ${Math.round(look.size * 100)}%`}>
        <Slider min={0.7} max={1.6} step={0.05} value={[look.size]} onValueChange={([v]) => upd({ subLook: { ...look, size: v } }, null)} onValueCommit={() => upd({}, 'Студия: размер субтитров')} />
        <div className="text-[11px] text-zinc-500">Чтобы сдвинуть текст выше или ниже — потяните его прямо на превью</div>
      </Section>
      <Section title={`Фразы (${subs.length})`}>
        <div className="space-y-1">
          {subs.map((x, i) => (
            <div key={i} className="group flex items-start gap-1.5 rounded-lg bg-white/5 p-1.5">
              <button className="font-tc w-8 shrink-0 pt-1 text-left text-[10px] text-zinc-500 hover:text-cyan-400" title="Перейти" onClick={() => setCursor(c.start + x.start)}>
                {x.start.toFixed(1)}
              </button>
              <textarea
                rows={x.text.includes('\n') ? 2 : 1}
                className="min-w-0 flex-1 resize-none bg-transparent leading-snug outline-none"
                value={x.text}
                onFocus={() => setCursor(c.start + x.start)}
                onChange={(e) => setText(i, e.target.value, null)}
                onBlur={() => upd({}, 'Студия: текст субтитра')}
              />
              <button className="shrink-0 rounded p-1 text-zinc-500 opacity-0 hover:text-rose-400 group-hover:opacity-100" title="Удалить фразу" onClick={() => upd({ subs: subs.filter((_, j) => j !== i) }, 'Студия: удалить фразу')}>
                <Trash2 className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      </Section>
      <div className="grid grid-cols-2 gap-2">
        <button className={ghost} disabled={busy} onClick={run}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />} Заново
        </button>
        <button className={cn(ghost, 'text-rose-400')} onClick={() => upd({ subs: undefined }, 'Студия: убрать субтитры')}>
          <Trash2 className="size-3.5" /> Убрать
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- Реклама

function LayoutPic({ id }: { id: BannerLayout }) {
  return (
    <div className="relative mx-auto h-16 w-9 overflow-hidden rounded-md bg-gradient-to-br from-sky-700 to-emerald-700 ring-1 ring-white/20">
      {id === 'card' && (
        <>
          <div className="absolute inset-0 bg-black/60" />
          <div className="absolute left-2 right-2 top-3 h-3.5 rounded-sm bg-amber-300" />
          <div className="absolute left-2 right-2 top-[30px] h-1 rounded bg-white" />
          <div className="absolute left-3 right-3 top-[36px] h-1.5 rounded-sm bg-rose-500" />
        </>
      )}
      {id === 'bar' && (
        <>
          <div className="absolute inset-x-1 top-9 h-4 rounded-sm bg-white" />
          <div className="absolute left-1.5 top-[38px] size-3 rounded-sm bg-amber-300" />
          <div className="absolute left-5 right-2 top-[39px] h-1 rounded bg-zinc-800" />
          <div className="absolute left-5 right-3 top-[43px] h-1 rounded bg-rose-500" />
        </>
      )}
      {id === 'full' && (
        <>
          <div className="absolute inset-0 bg-gradient-to-b from-amber-300 to-fuchsia-600" />
          <div className="absolute left-1.5 right-1.5 top-8 h-1.5 rounded bg-white" />
          <div className="absolute left-3 right-3 top-[42px] h-1.5 rounded-sm bg-rose-500" />
        </>
      )}
    </div>
  )
}

/** Выбор ИИ для рекламы (Gemini по умолчанию, ChatGPT или без интернета на Mac) и ввод ключей. */
function AiProviderBox({
  provider,
  onProvider,
  gem,
  gpt,
  onRefresh,
}: {
  provider: AiProvider
  onProvider: (p: AiProvider) => void
  gem: string | null | undefined
  gpt: string | null | undefined
  onRefresh: () => void
}) {
  const [key, setKey] = useState('')
  const [edit, setEdit] = useState(false)
  const status = provider === 'gemini' ? gem : provider === 'openai' ? gpt : null
  const save = async (k: string) => {
    if (provider === 'gemini') await geminiKeySet(k)
    else if (provider === 'openai') await aiKeySet(k)
    setKey('')
    setEdit(false)
    onRefresh()
    if (k) toast.success(provider === 'gemini' ? 'Gemini подключён' : 'ChatGPT подключён')
  }
  const openKeys = () => {
    const url = provider === 'gemini' ? 'https://aistudio.google.com/apikey' : 'https://platform.openai.com/api-keys'
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke('open_url', { url }))
  }
  return (
    <div className="space-y-2">
      <Chips
        items={[
          { id: 'gemini' as const, label: 'Gemini' },
          { id: 'openai' as const, label: 'ChatGPT' },
          { id: 'mac' as const, label: 'На Mac' },
        ]}
        value={provider}
        onChange={(v) => {
          setEdit(false)
          setKey('')
          onProvider(v)
        }}
      />
      {provider === 'mac' ? (
        <div className="rounded-xl bg-white/5 px-3 py-2 text-[11px] leading-snug text-zinc-400">
          Без интернета: Apple Intelligence (тексты и картинки) и системный русский голос Mac.
        </div>
      ) : status && !edit ? (
        <div className={cn('flex items-center gap-2 rounded-xl px-3 py-2 text-[12px]', provider === 'gemini' ? 'bg-cyan-500/10' : 'bg-emerald-500/10')}>
          <Bot className={cn('size-4', provider === 'gemini' ? 'text-cyan-400' : 'text-emerald-400')} />
          <span className="flex-1">
            {provider === 'gemini' ? 'Gemini' : 'ChatGPT'} подключён <span className="text-zinc-500">· …{status}</span>
          </span>
          <button className="text-zinc-400 hover:text-white" onClick={() => setEdit(true)}>
            сменить
          </button>
        </div>
      ) : (
        <div className="space-y-2 rounded-xl bg-white/5 p-3">
          <div className="flex items-center gap-2 font-medium">
            <Bot className={cn('size-4', provider === 'gemini' ? 'text-cyan-400' : 'text-emerald-400')} /> Подключить {provider === 'gemini' ? 'Google Gemini' : 'ChatGPT'}
          </div>
          <div className="text-[11px] leading-snug text-zinc-400">
            {provider === 'gemini'
              ? 'Тексты, картинки, короткие видео 9:16 и русская озвучка по одному ключу Google AI Studio. '
              : 'Картинки, тексты и озвучка от ChatGPT. Нужен ключ OpenAI API. '}
            <button className="text-cyan-400 underline" onClick={openKeys}>
              Получить ключ
            </button>
          </div>
          <input
            className={input}
            type="password"
            placeholder={provider === 'gemini' ? 'AIza…' : 'sk-…'}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && key.trim() && void save(key)}
          />
          <div className="grid grid-cols-2 gap-1.5">
            <button className={ghost} disabled={!key.trim()} onClick={() => save(key)}>
              Сохранить
            </button>
            {status ? (
              <button className={cn(ghost, 'text-rose-400')} onClick={() => save('')}>
                Отключить
              </button>
            ) : (
              <span />
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function AdPanel({ c, upd }: { c: ShortClip; upd: Upd }) {
  const b = c.banner
  const voice = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => {
    if (voice.current) player.stopAudition(voice.current)
    voice.current = null
  }, [c.id, b?.voice?.mediaId])
  const cursor = useEditor((s) => s.cursor)
  const [about, setAbout] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [gem, setGem] = useState<string | null | undefined>(undefined)
  const [gpt, setGpt] = useState<string | null | undefined>(undefined)
  const [provider, setProvider] = useState<AiProvider>(() => getSetting('aiProvider') ?? 'gemini')
  const refresh = () => {
    void geminiKeyStatus().then(setGem).catch(() => setGem(null))
    void aiKeyStatus().then(setGpt).catch(() => setGpt(null))
  }
  useEffect(refresh, [])
  const pickProvider = (p: AiProvider) => {
    setProvider(p)
    setSetting('aiProvider', p)
  }
  if (!b)
    return (
      <div className="space-y-4">
        <PanelTitle>Реклама</PanelTitle>
        <div className="space-y-3 rounded-2xl bg-white/5 p-5 text-center">
          <Megaphone className="mx-auto size-10 text-fuchsia-400" />
          <div className="text-[14px] font-medium">Рекламная вставка</div>
          <div className="text-[12px] text-zinc-400">Видео встаёт на паузу, поверх — картинка или ролик 9:16, заголовок, кнопка и озвучка диктора. Всё делает Gemini (или ChatGPT / Mac).</div>
          <button
            className={hero}
            onClick={() => {
              const at = cursor > c.start && cursor < c.end ? cursor - c.start : undefined
              upd({ banner: newBanner(c, at) }, 'Студия: реклама')
            }}
          >
            <Megaphone className="size-4" /> Добавить рекламу
          </button>
        </div>
      </div>
    )
  const cur = () => (useEditor.getState().doc.shorts ?? []).find((x) => x.id === c.id)?.banner ?? b
  const set = (patch: Partial<ShortBanner>, label: string | null) => updShort(c.id, { banner: { ...cur(), ...patch } }, label)
  const layout = b.layout ?? 'card'
  const visual: 'image' | 'video' = b.visual ?? 'image'
  /** Фактический провайдер с учётом подключённых ключей. */
  const activeProv: AiProvider = provider === 'gemini' ? (gem ? 'gemini' : 'mac') : provider === 'openai' ? (gpt ? 'openai' : 'mac') : 'mac'
  const engine: AiProvider = b.voice?.engine ?? (gem && provider === 'gemini' ? 'gemini' : gpt && provider === 'openai' ? 'openai' : gem ? 'gemini' : gpt ? 'openai' : 'mac')
  const importOne = async (path: string) => {
    const { importPaths } = await import('@/engine/media')
    const [id] = await importPaths([path])
    return id
  }
  /** Озвучить текст и подогнать длительность рекламы под голос. Возвращает длительность, с. */
  const speak = async (text: string, eng = engine): Promise<number | null> => {
    if (!text.trim()) return null
    setBusy(eng === 'gemini' ? 'Gemini озвучивает…' : 'Озвучиваю…')
    try {
      const voiceName = eng === 'gemini' ? (getSetting('geminiVoice') ?? 'Kore') : eng === 'openai' ? (getSetting('gptVoice') ?? 'nova') : undefined
      const v = await genVoice(text, eng, voiceName)
      const id = await importOne(v.path)
      const dur = Math.max(3, Math.ceil((v.dur + 0.6) * 2) / 2)
      set({ voice: { text, engine: eng, mediaId: id }, dur }, 'Студия: озвучка рекламы')
      return dur
    } catch (err) {
      toast.error(`Озвучка: ${String(err)}`)
      return null
    } finally {
      setBusy(null)
    }
  }
  /** Сделать рекламу целиком: тексты → озвучка → картинка или вертикальное видео 9:16 под длительность голоса. */
  const magic = async () => {
    const what = about.trim()
    if (!what) return toast.info('Напишите в двух словах, что рекламируете')
    const provLabel = activeProv === 'gemini' ? 'Gemini' : activeProv === 'openai' ? 'ChatGPT' : 'Mac'
    setBusy(`${provLabel} пишет тексты…`)
    let voice = ''
    try {
      const r = await genAdText(what, activeProv)
      voice = r.voice
      set({ title: r.title, subtitle: r.subtitle, cta: r.cta || b.cta }, 'Студия: тексты рекламы')
    } catch (err) {
      toast.error(String(err), { description: activeProv === 'mac' ? 'Подключите Gemini или ChatGPT, либо напишите тексты вручную' : undefined })
    }
    const voiceEng: AiProvider = activeProv
    const voiceDur = await speak(voice || [cur().title, cur().subtitle, cur().cta].filter(Boolean).join('. '), voiceEng)
    if (layout !== 'bar') {
      if (visual === 'video') {
        if (!gem) {
          toast.info('Для генерации видео 9:16 подключите ключ Gemini')
        } else {
          const targetDur = Math.max(3, Math.min(15, Math.round(voiceDur ?? cur().dur ?? 8)))
          setBusy(`Gemini снимает видео ${targetDur} с… (1–2 мин)`)
          try {
            const v = await genAdVideo(what, targetDur)
            const id = await importOne(v.path)
            if (id) set({ mediaId: id, ...(voiceDur ? {} : { dur: Math.round(v.dur * 2) / 2 }) }, 'Студия: видео рекламы')
          } catch (err) {
            toast.error(`Видео: ${String(err)}`, { description: 'Можно переключить на картинку или выбрать файл' })
          }
        }
      } else {
        setBusy(activeProv === 'gemini' ? 'Gemini рисует картинку…' : activeProv === 'openai' ? 'ChatGPT рисует картинку… (до минуты)' : 'Рисую картинку…')
        try {
          const id = await importOne(await genAdImage(what, activeProv))
          if (id) set({ mediaId: id }, 'Студия: картинка рекламы')
        } catch (err) {
          toast.error(String(err), { description: 'Картинку можно выбрать из файла' })
        }
      }
    }
    setBusy(null)
  }
  const newMedia = async (kind: 'image' | 'video') => {
    const what = about.trim() || b.title
    if (!what) return toast.info('Опишите, что рекламируете')
    if (kind === 'video') {
      if (!gem) return toast.info('Для генерации видео 9:16 подключите ключ Gemini')
      const targetDur = Math.max(3, Math.min(15, Math.round(cur().dur || 8)))
      setBusy(`Gemini снимает видео ${targetDur} с… (1–2 мин)`)
      try {
        const v = await genAdVideo(what, targetDur)
        const id = await importOne(v.path)
        if (id) set({ mediaId: id, visual: 'video' }, 'Студия: видео рекламы')
      } catch (err) {
        toast.error(`Видео: ${String(err)}`)
      } finally {
        setBusy(null)
      }
      return
    }
    setBusy(activeProv === 'gemini' ? 'Gemini рисует картинку…' : activeProv === 'openai' ? 'ChatGPT рисует картинку… (до минуты)' : 'Рисую картинку…')
    try {
      const id = await importOne(await genAdImage(what, activeProv))
      if (id) set({ mediaId: id, visual: 'image' }, 'Студия: картинка рекламы')
    } catch (err) {
      toast.error(String(err))
    } finally {
      setBusy(null)
    }
  }
  const pickMedia = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const f = await open({
      title: 'Картинка или видео для рекламы',
      filters: [{ name: 'Изображения и видео', extensions: ['png', 'jpg', 'jpeg', 'heic', 'webp', 'mp4', 'mov', 'm4v'] }],
    })
    if (typeof f === 'string') {
      const id = await importOne(f)
      if (id) set({ mediaId: id }, 'Студия: фон рекламы')
    }
  }
  const listen = () => {
    const m = mediaById(b.voice?.mediaId ?? null)
    if (!m?.url) return
    const a = voice.current = new Audio(m.url)
    player.auditionMedia(a)
  }
  const media = mediaById(b.mediaId ?? null)
  const vm = mediaById(b.voice?.mediaId ?? null)
  return (
    <div className="space-y-5">
      <PanelTitle>Реклама</PanelTitle>
      {gem !== undefined && gpt !== undefined && <AiProviderBox provider={provider} onProvider={pickProvider} gem={gem} gpt={gpt} onRefresh={refresh} />}
      <Section title="Что рекламируем">
        <input className={input} placeholder="Например: курс монтажа со скидкой 30%" value={about} onChange={(e) => setAbout(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void magic()} />
        {layout !== 'bar' && (
          <Chips
            items={[
              { id: 'image' as const, label: 'Картинка' },
              { id: 'video' as const, label: 'Видео 9:16 (Gemini)' },
            ]}
            value={visual}
            onChange={(v) => set({ visual: v }, 'Студия: вид рекламы')}
          />
        )}
        <button className={hero} disabled={!!busy} onClick={magic}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
          {busy ?? 'Сделать рекламу'}
        </button>
        <div className="text-[11px] text-zinc-500">
          {visual === 'video' && layout !== 'bar'
            ? 'Тексты, русская озвучка диктора и вертикальное видео 9:16 — одной кнопкой. Звук самого видео приглушается под диктора.'
            : 'Тексты, картинка и озвучка — одной кнопкой. Видео ролика встаёт на паузу, пока идёт реклама.'}
        </div>
      </Section>
      <Section title="Макет">
        <div className="grid grid-cols-3 gap-2">
          {BANNER_LAYOUTS.map((l) => (
            <button
              key={l.id}
              title={l.hint}
              className={cn('space-y-1.5 rounded-xl p-2 ring-2', layout === l.id ? 'bg-white/10 ring-fuchsia-400' : 'bg-white/5 ring-transparent hover:bg-white/10')}
              onClick={() => set({ layout: l.id }, 'Студия: макет рекламы')}
            >
              <LayoutPic id={l.id} />
              <div className="text-[12px]">{l.label}</div>
            </button>
          ))}
        </div>
      </Section>
      <Section title="Тексты">
        <input className={input} placeholder="Заголовок" value={b.title} onChange={(e) => set({ title: e.target.value }, null)} onBlur={() => set({}, 'Студия: заголовок рекламы')} />
        <input className={input} placeholder="Подзаголовок (необязательно)" value={b.subtitle} onChange={(e) => set({ subtitle: e.target.value }, null)} onBlur={() => set({}, 'Студия: подзаголовок рекламы')} />
        <input className={input} placeholder="Кнопка: «Ссылка в описании»" value={b.cta} onChange={(e) => set({ cta: e.target.value }, null)} onBlur={() => set({}, 'Студия: кнопка рекламы')} />
      </Section>
      <Section title={`Озвучка${vm ? ` · ${vm.duration.toFixed(1)} с` : ''}`}>
        <textarea
          rows={3}
          className={cn(input, 'h-auto resize-none py-2')}
          placeholder="Текст диктора: «Хотите монтировать как профи? …»"
          value={b.voice?.text ?? ''}
          onChange={(e) => set({ voice: { ...b.voice, text: e.target.value } }, null)}
          onBlur={() => set({}, 'Студия: текст озвучки')}
        />
        <Chips
          items={[
            { id: 'gemini' as const, label: 'Gemini' },
            { id: 'openai' as const, label: 'ChatGPT' },
            { id: 'mac' as const, label: 'Mac' },
          ]}
          value={engine}
          onChange={(v) => {
            if (v === 'gemini' && !gem) return toast.info('Сначала подключите ключ Gemini сверху')
            if (v === 'openai' && !gpt) return toast.info('Сначала подключите ключ ChatGPT сверху')
            set({ voice: { text: b.voice?.text ?? '', ...b.voice, engine: v } }, 'Студия: голос')
          }}
        />
        {engine === 'gemini' && <GeminiVoicePick />}
        {engine === 'openai' && <GptVoicePick />}
        <div className="grid grid-cols-2 gap-1.5">
          <button className={ghost} disabled={!!busy || !b.voice?.text?.trim()} onClick={() => speak(b.voice?.text ?? '')}>
            <Mic className="size-3.5" /> {vm ? 'Переозвучить' : 'Озвучить'}
          </button>
          <button className={ghost} disabled={!vm} onClick={listen}>
            <Volume2 className="size-3.5" /> Слушать
          </button>
        </div>
      </Section>
      {layout !== 'bar' && (
        <Section title={media?.kind === 'video' ? `Видео рекламы · ${media.duration.toFixed(1)} с` : 'Картинка или видео'}>
          <div className="flex items-center gap-2">
            <div className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-white/5">
              {media?.url ? (
                <>
                  <img src={media.thumbs[0]?.src ?? media.url} className="size-full object-cover" />
                  {media.kind === 'video' && <Film className="absolute right-1 bottom-1 size-3.5 text-white drop-shadow" />}
                </>
              ) : (
                <ImagePlus className="size-5 text-zinc-500" />
              )}
            </div>
            <div className="grid flex-1 grid-cols-2 gap-1.5">
              <button className={ghost} disabled={!!busy} onClick={() => newMedia('image')}>
                <Sparkles className="size-3.5" /> Картинка
              </button>
              <button className={ghost} disabled={!!busy} onClick={() => newMedia('video')}>
                <Film className="size-3.5" /> Видео 9:16
              </button>
              <button className={ghost} onClick={pickMedia}>
                Из файла
              </button>
              <button className={ghost} disabled={!media} onClick={() => set({ mediaId: undefined }, 'Студия: без фона рекламы')}>
                Убрать
              </button>
            </div>
          </div>
        </Section>
      )}
      <Section title={`Длительность: ${b.dur.toFixed(1)} с${vm ? ' (под озвучку)' : ''}`}>
        <Chips items={[3, 5, 8, 12].map((v) => ({ id: v, label: `${v} с` }))} value={b.dur} onChange={(v) => set({ dur: v }, 'Студия: длительность рекламы')} />
      </Section>
      <Toggle on={b.paid} onChange={(v) => set({ paid: v }, 'Студия: пометка «Реклама»')} label="Пометка «Реклама»" hint="В кадре и при загрузке на YouTube" />
      <div className="grid grid-cols-2 gap-2">
        <button className={ghost} title="Реклама начнётся с текущего места" onClick={() => cursor >= c.start && cursor < c.end && set({ at: cursor - c.start }, 'Студия: место рекламы')}>
          Сюда (курсор)
        </button>
        <button className={cn(ghost, 'text-rose-400')} onClick={() => upd({ banner: undefined }, 'Студия: убрать рекламу')}>
          <Trash2 className="size-3.5" /> Убрать
        </button>
      </div>
      <div className="text-[11px] text-zinc-500">Место рекламы можно перетащить на полосе под превью.</div>
    </div>
  )
}

function GeminiVoicePick() {
  const [v, setV] = useState(getSetting('geminiVoice') ?? 'Kore')
  return (
    <select
      className={cn(input, 'px-2')}
      value={v}
      onChange={(e) => {
        setV(e.target.value)
        setSetting('geminiVoice', e.target.value)
      }}
    >
      {GEMINI_VOICES.map((x) => (
        <option key={x.id} value={x.id}>
          {x.label}
        </option>
      ))}
    </select>
  )
}

function GptVoicePick() {
  const [v, setV] = useState(getSetting('gptVoice') ?? 'nova')
  return (
    <select
      className={cn(input, 'px-2')}
      value={v}
      onChange={(e) => {
        setV(e.target.value)
        setSetting('gptVoice', e.target.value)
      }}
    >
      {GPT_VOICES.map((x) => (
        <option key={x.id} value={x.id}>
          {x.label}
        </option>
      ))}
    </select>
  )
}

// ---------------------------------------------------------------- Публикация

const SITES = {
  youtube: { label: 'YouTube Shorts', url: 'https://www.youtube.com/upload', color: 'bg-[#ff0033]' },
  tiktok: { label: 'TikTok', url: 'https://www.tiktok.com/tiktokstudio/upload', color: 'bg-black ring-1 ring-white/30' },
} as const
type Provider = keyof typeof SITES

export function PublishPanel({ c, upd }: { c: ShortClip; upd: Upd }) {
  const pub = c.pub ?? { title: c.name, desc: '', tags: '' }
  const busy = useStudio((s) => s.busy)
  const [last, setLast] = useState<string | null>(null)
  const setPub = (patch: Partial<typeof pub>, label: string | null) => upd({ pub: { ...pub, ...patch } }, label)
  const tags = pub.tags
    .split(/[,\s]+/)
    .map((t) => t.replace(/^#/, ''))
    .filter(Boolean)
  const caption = [pub.title, pub.desc, tags.map((t) => `#${t}`).join(' ')].filter(Boolean).join('\n\n')

  const share = async (p: Provider) => {
    const [file] = await exportShorts([c])
    if (!file) return
    setLast(file)
    await navigator.clipboard.writeText(caption).catch(() => {})
    await reveal(file)
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('open_url', { url: SITES[p].url }).catch(() => {})
    toast.success('Ролик готов — перетащите его из Finder на страницу загрузки', { description: 'Заголовок, описание и хэштеги уже скопированы: вставьте ⌘V', duration: 10000 })
  }

  return (
    <div className="space-y-5">
      <PanelTitle>Публикация</PanelTitle>
      <Section title="Подпись к ролику">
        <input className={input} maxLength={100} placeholder="Заголовок" value={pub.title} onChange={(e) => setPub({ title: e.target.value }, null)} onBlur={() => setPub({}, 'Студия: заголовок')} />
        <textarea rows={3} className={cn(input, 'h-auto resize-none py-2')} placeholder="Описание" value={pub.desc} onChange={(e) => setPub({ desc: e.target.value }, null)} onBlur={() => setPub({}, 'Студия: описание')} />
        <input className={input} placeholder="#хэштеги через пробел" value={pub.tags} onChange={(e) => setPub({ tags: e.target.value }, null)} onBlur={() => setPub({}, 'Студия: хэштеги')} />
        <button className={cn(ghost, 'w-full')} onClick={() => void navigator.clipboard.writeText(caption).then(() => toast.success('Подпись скопирована'))}>
          <Copy className="size-3.5" /> Скопировать подпись
        </button>
      </Section>
      <Section title="Куда">
        {(Object.keys(SITES) as Provider[]).map((p) => (
          <button key={p} disabled={!!busy} className={cn('flex w-full items-center gap-3 rounded-xl px-4 py-3 text-left font-semibold text-white hover:brightness-110 disabled:opacity-50', SITES[p].color)} onClick={() => share(p)}>
            <Upload className="size-4" />
            <span className="flex-1">{SITES[p].label}</span>
            <ExternalLink className="size-3.5 opacity-70" />
          </button>
        ))}
        <div className="text-[11px] leading-snug text-zinc-500">Ролик экспортируется в «Фильмы/JurasCodec/Shorts», подпись копируется, а в браузере открывается страница загрузки — останется перетащить файл и вставить подпись.</div>
        {last && (
          <button className={cn(ghost, 'w-full')} onClick={() => reveal(last)}>
            <FolderOpen className="size-3.5" /> Показать файл
          </button>
        )}
      </Section>
      <ApiUpload c={c} title={pub.title || c.name} desc={[pub.desc, tags.map((t) => `#${t}`).join(' ')].filter(Boolean).join('\n\n')} tags={tags.join(',')} />
    </div>
  )
}

/** Загрузка без браузера через API — для тех, у кого есть свой ключ приложения Google / TikTok. */
function ApiUpload({ c, title, desc, tags }: { c: ShortClip; title: string; desc: string; tags: string }) {
  const [open, setOpen] = useState(false)
  const [acc, setAcc] = useState<Record<string, { name: string }>>({})
  const [keys, setKeys] = useState<Record<string, { id: string; secret: string }>>(() => {
    const ids = getSetting('pubClients')
    return { youtube: { id: ids.youtube ?? '', secret: '' }, tiktok: { id: ids.tiktok ?? '', secret: '' } }
  })
  const [state, setState] = useState<string | null>(null)
  const refresh = async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    setAcc(await invoke('jc_accounts'))
  }
  useEffect(() => {
    if (!open) return
    let alive = true
    void import('@tauri-apps/api/core').then(({ invoke }) => invoke<Record<string, { name: string }>>('jc_accounts')).then((a) => alive && setAcc(a))
    let un: (() => void) | undefined
    void import('@tauri-apps/api/event').then(({ listen }) => listen<{ p: number }>('upload-progress', (e) => setState(`Загрузка — ${Math.round(e.payload.p * 100)}%`)).then((f) => (un = f)))
    return () => {
      alive = false
      un?.()
    }
  }, [open])
  const login = async (p: Provider) => {
    const k = keys[p]
    if (!k?.id.trim() || !k.secret.trim()) return toast.info('Введите ключ и секрет своего приложения')
    setState('Подтвердите вход в браузере…')
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      await invoke<string>('jc_oauth', { provider: p, clientId: k.id.trim(), clientSecret: k.secret.trim() })
      setSetting('pubClients', { ...getSetting('pubClients'), [p]: k.id.trim() })
      await refresh()
    } catch (err) {
      toast.error(`Вход: ${String(err)}`)
    } finally {
      setState(null)
    }
  }
  const upload = async (p: Provider) => {
    const [file] = await exportShorts([c])
    if (!file) return
    setState('Загрузка…')
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const r = JSON.parse(await invoke<string>('jc_upload', { provider: p, file, title, desc, tags, paid: !!c.banner?.paid })) as { id: string; url?: string }
      if (r.url) await navigator.clipboard.writeText(r.url).catch(() => {})
      toast.success(p === 'youtube' ? 'Загружено на YouTube (по ссылке), ссылка скопирована' : 'Ролик в черновиках TikTok — опубликуйте в приложении', { description: r.url ?? r.id })
    } catch (err) {
      toast.error(`Загрузка: ${String(err)}`)
    } finally {
      setState(null)
    }
  }
  return (
    <div className="rounded-xl bg-white/[0.03]">
      <button className="flex w-full items-center gap-2 px-3 py-2 text-[12px] text-zinc-400 hover:text-zinc-200" onClick={() => setOpen(!open)}>
        <ChevronDown className={cn('size-3.5 transition-transform', !open && '-rotate-90')} /> Загрузка без браузера (свой ключ API)
      </button>
      {open && (
        <div className="space-y-3 px-3 pb-3">
          {state && <div className="text-[12px] text-cyan-400">{state}</div>}
          {(['youtube', 'tiktok'] as Provider[]).map((p) => (
            <div key={p} className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px] font-medium">
                {SITES[p].label}
                {acc[p] && (
                  <button className="flex items-center gap-1 text-[11px] text-zinc-500 hover:text-zinc-200" onClick={() => void import('@tauri-apps/api/core').then(({ invoke }) => invoke('jc_logout', { provider: p })).then(refresh)}>
                    <LogOut className="size-3" /> выйти
                  </button>
                )}
              </div>
              {acc[p] ? (
                <button className={cn(ghost, 'w-full')} disabled={!!state} onClick={() => upload(p)}>
                  <Upload className="size-3.5" /> Загрузить ({acc[p].name || 'аккаунт'}) — {p === 'youtube' ? 'по ссылке' : 'в черновики'}
                </button>
              ) : (
                <>
                  <input className={input} placeholder={p === 'youtube' ? 'Client ID (Google, Desktop app)' : 'Client key (TikTok)'} value={keys[p]?.id ?? ''} onChange={(e) => setKeys((k) => ({ ...k, [p]: { id: e.target.value, secret: k[p]?.secret ?? '' } }))} />
                  <input className={input} type="password" placeholder="Client secret" value={keys[p]?.secret ?? ''} onChange={(e) => setKeys((k) => ({ ...k, [p]: { id: k[p]?.id ?? '', secret: e.target.value } }))} />
                  <div className="text-[10px] text-zinc-500">
                    Адрес возврата: <span className="select-all font-mono">{p === 'youtube' ? 'http://127.0.0.1:53681' : 'http://localhost:53682/callback/'}</span>
                  </div>
                  <button className={cn(ghost, 'w-full')} disabled={!!state} onClick={() => login(p)}>
                    <LogIn className="size-3.5" /> Войти
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

