// Вкладки Студии Shorts: авто-кадр (этап 2), субтитры (3), баннер (5), публикация в YouTube и TikTok (6–7).

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Copy, ImagePlus, Loader2, LogIn, LogOut, ScanFace, Sparkles, Trash2, Upload, Wand2 } from 'lucide-react'
import { Slider } from '@/components/ui/slider'
import { analyzeTrack, genBannerImage, genBannerText, newBanner, renderShort, shortFileName, SUB_STYLES, transcribeShort } from '@/lib/shorts'
import { getSetting, setSetting } from '@/lib/settings'
import { cn } from '@/lib/utils'
import { mediaById, setCursor, useEditor } from '@/store/editor'
import type { ShortBanner, ShortClip } from '@/store/types'

type Upd = (patch: Partial<ShortClip>, label: string | null) => void

const btn = 'flex w-full items-center justify-center gap-1.5 rounded border px-2 py-1 hover:bg-accent disabled:opacity-40'
const input = 'h-7 w-full rounded border bg-background px-2'

function Label({ children }: { children: React.ReactNode }) {
  return <div className="text-[10px] text-muted-foreground">{children}</div>
}

// ---------------------------------------------------------------- этап 2: авто-кадр

export function AutoFrame({ c, upd }: { c: ShortClip; upd: Upd }) {
  const [p, setP] = useState<number | null>(null)
  const run = async () => {
    setP(0)
    try {
      const track = await analyzeTrack(c, setP)
      if (!track.length) toast.info('Лиц и заметных объектов не найдено — кадр остаётся по фокусу')
      else {
        upd({ track }, 'Студия: авто-кадр')
        toast.success(`Авто-кадр: ${track.length} ключей`)
      }
    } catch (err) {
      toast.error(`Авто-кадр: ${String(err)}`)
    } finally {
      setP(null)
    }
  }
  return (
    <div className="space-y-1">
      <button className={btn} disabled={p !== null} onClick={run} title="Найти лицо (или главный объект) в каждом кадре и вести за ним вертикальный кадр">
        {p !== null ? <Loader2 className="size-3.5 animate-spin" /> : <ScanFace className="size-3.5" />}
        {p !== null ? `Поиск лица… ${Math.round(p * 100)}%` : c.track?.length ? 'Пересчитать авто-кадр' : 'Авто-кадр по лицу'}
      </button>
      {!!c.track?.length && (
        <div className="flex items-center justify-between text-[10px] text-muted-foreground">
          <span>Кадр ведёт за лицом ({c.track.length} ключей)</span>
          <button className="underline hover:text-foreground" onClick={() => upd({ track: undefined }, 'Студия: без авто-кадра')}>
            сбросить
          </button>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- этап 3: субтитры

export function SubsTab({ c, upd }: { c: ShortClip; upd: Upd }) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      const r = await transcribeShort(c, new AbortController().signal)
      if (!r.phrases.length) toast.info('Речь не найдена')
      else upd({ subs: r.phrases, subStyle: c.subStyle ?? 'classic' }, 'Студия: субтитры')
    } catch (err) {
      toast.error(`Распознавание: ${String(err)}`)
    } finally {
      setBusy(false)
    }
  }
  const subs = c.subs ?? []
  const style = c.subStyle ?? 'classic'
  const setText = (i: number, text: string, label: string | null) => upd({ subs: subs.map((x, j) => (j === i ? { ...x, text } : x)) }, label)
  return (
    <div className="space-y-2">
      <button className={btn} disabled={busy} onClick={run} title="Речь ролика распознаётся на этом Mac, без интернета">
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Wand2 className="size-3.5" />}
        {busy ? 'Распознавание…' : subs.length ? 'Распознать заново' : 'Распознать речь'}
      </button>
      <Label>Шаблон</Label>
      <div className="grid grid-cols-2 gap-1">
        {SUB_STYLES.map((s) => (
          <button key={s.id} className={cn('rounded border px-1 py-1.5', style === s.id ? 'border-primary bg-primary/15' : 'hover:bg-accent')} onClick={() => upd({ subStyle: s.id }, 'Студия: шаблон субтитров')}>
            <StyleSample id={s.id} />
            <div className="mt-0.5 text-[10px]">{s.label}</div>
          </button>
        ))}
      </div>
      {!!subs.length && (
        <>
          <div className="flex items-center justify-between">
            <Label>Фразы ({subs.length}) — текст можно править</Label>
            <button className="text-[10px] text-destructive underline" onClick={() => upd({ subs: undefined }, 'Студия: убрать субтитры')}>
              убрать все
            </button>
          </div>
          <div className="space-y-1">
            {subs.map((x, i) => (
              <div key={i} className="flex gap-1">
                <button className="font-tc w-9 shrink-0 pt-1 text-left text-[10px] text-muted-foreground hover:text-foreground" title="Перейти" onClick={() => setCursor(c.start + x.start)}>
                  {x.start.toFixed(1)}
                </button>
                <textarea
                  rows={x.text.includes('\n') ? 2 : 1}
                  className="min-w-0 flex-1 resize-none rounded border bg-background px-1.5 py-0.5 leading-snug"
                  value={x.text}
                  onChange={(e) => setText(i, e.target.value, null)}
                  onBlur={() => upd({}, 'Студия: текст субтитра')}
                />
                <button className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-destructive" title="Удалить фразу" onClick={() => upd({ subs: subs.filter((_, j) => j !== i) }, 'Студия: удалить фразу')}>
                  <Trash2 className="size-3" />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function StyleSample({ id }: { id: string }) {
  const st: Record<string, React.CSSProperties> = {
    classic: { color: '#fff', textShadow: '0 0 2px #000, 0 0 2px #000' },
    yellow: { color: '#ffe11a', textShadow: '0 0 2px #000, 1px 1px 2px #000' },
    box: { color: '#fff', background: 'rgba(0,0,0,0.75)', padding: '0 3px', fontWeight: 400 },
    neon: { color: '#9cf6ff', textShadow: '0 0 4px #0a4bff, 0 0 2px #0a4bff' },
    word: { color: '#fff', fontSize: 14, textShadow: '0 0 2px #000, 0 0 2px #000' },
  }
  return (
    <div className="flex h-6 items-center justify-center rounded bg-zinc-700">
      <span className="text-[11px] font-bold" style={st[id]}>
        {id === 'word' ? 'СЛОВО' : 'Привет'}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------- этап 5: баннер

export function BannerTab({ c, upd }: { c: ShortClip; upd: Upd }) {
  const b = c.banner
  const [about, setAbout] = useState('')
  const [imgPrompt, setImgPrompt] = useState('')
  const [imgStyle, setImgStyle] = useState('illustration')
  const [busy, setBusy] = useState<'text' | 'image' | null>(null)
  const cursor = useEditor((s) => s.cursor)
  const len = c.end - c.start
  if (!b)
    return (
      <div className="space-y-2">
        <div className="leading-relaxed text-muted-foreground">Рекламная вставка: кадр останавливается и темнеет, поверх — картинка, заголовок и призыв. Картинку и тексты можно сгенерировать на этом Mac.</div>
        <button className={btn} onClick={() => upd({ banner: newBanner(c) }, 'Студия: баннер')}>
          <ImagePlus className="size-3.5" /> Добавить баннер
        </button>
      </div>
    )
  const set = (patch: Partial<ShortBanner>, label: string | null) => upd({ banner: { ...b, ...patch } }, label)
  const genText = async () => {
    if (!about.trim()) return toast.info('Опишите, что рекламируете')
    setBusy('text')
    try {
      const r = await genBannerText(about)
      set({ title: r.title, subtitle: r.subtitle, cta: r.cta || b.cta }, 'Студия: тексты баннера')
      if (!imgPrompt) setImgPrompt(about)
    } catch (err) {
      toast.error(String(err))
    } finally {
      setBusy(null)
    }
  }
  const useImage = async (path: string) => {
    const { importPaths } = await import('@/engine/media')
    const [id] = await importPaths([path])
    if (id) set({ mediaId: id }, 'Студия: картинка баннера')
  }
  const genImage = async () => {
    const prompt = imgPrompt.trim() || about.trim() || b.title
    if (!prompt) return toast.info('Опишите картинку')
    setBusy('image')
    try {
      await useImage(await genBannerImage(prompt, imgStyle))
    } catch (err) {
      toast.error(String(err))
    } finally {
      setBusy(null)
    }
  }
  const pickImage = async () => {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const f = await open({ title: 'Картинка для баннера', filters: [{ name: 'Изображения', extensions: ['png', 'jpg', 'jpeg', 'heic', 'webp'] }] })
    if (typeof f === 'string') await useImage(f)
  }
  const img = mediaById(b.mediaId ?? null)
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-1">
        <button className="rounded border px-2 py-1 hover:bg-accent" title="Баннер начнётся с курсора" onClick={() => cursor >= c.start && cursor < c.end && set({ at: cursor - c.start }, 'Студия: момент баннера')}>
          С {b.at.toFixed(1)} с (курсор)
        </button>
        <button className="rounded border px-2 py-1 hover:bg-accent" onClick={() => setCursor(c.start + b.at)}>
          Перейти
        </button>
      </div>
      <Label>Длительность: {b.dur.toFixed(1)} с</Label>
      <Slider min={1} max={10} step={0.5} value={[b.dur]} onValueChange={([v]) => set({ dur: v }, null)} onValueCommit={() => set({}, 'Студия: длительность баннера')} />
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-primary" checked={b.freeze} onChange={(e) => set({ freeze: e.target.checked }, 'Студия: стоп-кадр')} />
        Стоп-кадр (ролик удлинится на {b.dur.toFixed(1)} с)
      </label>
      <label className="flex items-center gap-2">
        <input type="checkbox" className="accent-primary" checked={b.paid} onChange={(e) => set({ paid: e.target.checked }, 'Студия: пометка «Реклама»')} />
        Пометка «Реклама» в кадре и при загрузке
      </label>

      <div className="space-y-1 rounded border p-2">
        <Label>Сгенерировать тексты на этом Mac</Label>
        <input className={input} placeholder="Что рекламируем: «курс монтажа, скидка 30%»" value={about} onChange={(e) => setAbout(e.target.value)} />
        <button className={btn} disabled={busy !== null} onClick={genText}>
          {busy === 'text' ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} Придумать тексты
        </button>
      </div>
      <Label>Заголовок</Label>
      <input className={input} value={b.title} onChange={(e) => set({ title: e.target.value }, null)} onBlur={() => set({}, 'Студия: заголовок баннера')} />
      <Label>Подзаголовок</Label>
      <input className={input} value={b.subtitle} onChange={(e) => set({ subtitle: e.target.value }, null)} onBlur={() => set({}, 'Студия: подзаголовок баннера')} />
      <Label>Призыв (кнопка)</Label>
      <input className={input} value={b.cta} onChange={(e) => set({ cta: e.target.value }, null)} onBlur={() => set({}, 'Студия: призыв баннера')} />

      <div className="space-y-1 rounded border p-2">
        <Label>Картинка{img ? `: ${img.name}` : ''}</Label>
        <input className={input} placeholder="Описание картинки (по умолчанию — тема рекламы)" value={imgPrompt} onChange={(e) => setImgPrompt(e.target.value)} />
        <select className="h-7 w-full rounded border bg-background px-1" value={imgStyle} onChange={(e) => setImgStyle(e.target.value)}>
          <option value="illustration">Иллюстрация</option>
          <option value="animation">Анимация (3D)</option>
          <option value="sketch">Эскиз</option>
        </select>
        <div className="grid grid-cols-2 gap-1">
          <button className={btn} disabled={busy !== null} onClick={genImage}>
            {busy === 'image' ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />} Создать
          </button>
          <button className={btn} onClick={pickImage}>
            Из файла…
          </button>
        </div>
        {img && (
          <button className="text-[10px] text-muted-foreground underline" onClick={() => set({ mediaId: undefined }, 'Студия: без картинки')}>
            убрать картинку
          </button>
        )}
      </div>
      <button className={cn(btn, 'border-destructive/50 text-destructive hover:bg-destructive/10')} onClick={() => upd({ banner: undefined }, 'Студия: убрать баннер')}>
        <Trash2 className="size-3.5" /> Убрать баннер
      </button>
      {b.at + 0.01 > len && <div className="text-[10px] text-destructive">Баннер стоит за концом ролика</div>}
    </div>
  )
}

// ---------------------------------------------------------------- этапы 6–7: публикация

type Provider = 'youtube' | 'tiktok'
const PROVIDERS: { id: Provider; label: string; key: string; secret: string; where: string; redirect: string; dest: string }[] = [
  {
    id: 'youtube',
    label: 'YouTube',
    key: 'Client ID (Google)',
    secret: 'Client secret',
    where: 'console.cloud.google.com → APIs → YouTube Data API v3 → Credentials → OAuth client ID → тип «Desktop app»',
    redirect: 'http://127.0.0.1:53681',
    dest: 'по ссылке (unlisted)',
  },
  {
    id: 'tiktok',
    label: 'TikTok',
    key: 'Client key (TikTok)',
    secret: 'Client secret',
    where: 'developers.tiktok.com → Manage apps → Login Kit + Content Posting API (scope video.upload)',
    redirect: 'http://localhost:53682/callback/',
    dest: 'в черновики (доделать в приложении TikTok)',
  },
]

export function PublishTab({ c, upd, quality }: { c: ShortClip; upd: Upd; quality: 'medium' | 'high' }) {
  const [acc, setAcc] = useState<Record<string, { name: string; client: string }>>({})
  const [keys, setKeys] = useState<{ [k in Provider]?: { id: string; secret: string } }>({})
  const [busy, setBusy] = useState<{ what: string; p: number } | null>(null)
  const [links, setLinks] = useState<Record<string, string>>({})
  const abort = useRef<AbortController | null>(null)
  const pub = c.pub ?? { title: c.name, desc: '', tags: '' }
  const setPub = (patch: Partial<typeof pub>, label: string | null) => upd({ pub: { ...pub, ...patch } }, label)

  const refresh = async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    setAcc(await invoke('jc_accounts'))
  }
  useEffect(() => {
    void refresh()
    const ids = getSetting('pubClients')
    setKeys({ youtube: { id: ids.youtube ?? '', secret: '' }, tiktok: { id: ids.tiktok ?? '', secret: '' } })
    let un: (() => void) | undefined
    void import('@tauri-apps/api/event').then(({ listen }) =>
      listen<{ provider: string; p: number }>('upload-progress', (e) => setBusy((b) => (b ? { ...b, p: 0.5 + e.payload.p / 2 } : b))).then((f) => (un = f)),
    )
    return () => un?.()
  }, [])

  const login = async (p: Provider) => {
    const k = keys[p]
    if (!k?.id.trim() || !k.secret.trim()) return toast.info('Введите ключ и секрет вашего приложения')
    setBusy({ what: `Вход в ${p === 'youtube' ? 'YouTube' : 'TikTok'} — подтвердите в браузере…`, p: 0 })
    try {
      const { invoke } = await import('@tauri-apps/api/core')
      const r = JSON.parse(await invoke<string>('jc_oauth', { provider: p, clientId: k.id.trim(), clientSecret: k.secret.trim() })) as { name?: string }
      setSetting('pubClients', { ...getSetting('pubClients'), [p]: k.id.trim() })
      setKeys((x) => ({ ...x, [p]: { id: k.id, secret: '' } }))
      toast.success(`Вход выполнен${r.name ? `: ${r.name}` : ''}`)
      await refresh()
    } catch (err) {
      toast.error(`Вход: ${String(err)}`)
    } finally {
      setBusy(null)
    }
  }
  const logout = async (p: Provider) => {
    const { invoke } = await import('@tauri-apps/api/core')
    await invoke('jc_logout', { provider: p })
    await refresh()
  }

  const upload = async (p: Provider) => {
    const { videoDir } = await import('@tauri-apps/api/path')
    const out = `${await videoDir()}/JurasCodec/Shorts/${shortFileName(c)}`
    abort.current = new AbortController()
    try {
      setBusy({ what: `Рендер «${c.name}»`, p: 0 })
      await renderShort(c, out, quality, (x) => setBusy({ what: `Рендер «${c.name}»`, p: x / 2 }), abort.current.signal)
      setBusy({ what: `Загрузка в ${p === 'youtube' ? 'YouTube' : 'TikTok'}`, p: 0.5 })
      const { invoke } = await import('@tauri-apps/api/core')
      const tags = pub.tags
        .split(/[,\s]+/)
        .map((t) => t.replace(/^#/, ''))
        .filter(Boolean)
        .join(',')
      const raw = await invoke<string>('jc_upload', { provider: p, file: out, title: pub.title || c.name, desc: pub.desc, tags, paid: !!c.banner?.paid })
      const r = JSON.parse(raw) as { id: string; url?: string }
      if (r.url) setLinks((l) => ({ ...l, [p]: r.url! }))
      toast.success(p === 'youtube' ? 'Загружено на YouTube (доступ по ссылке)' : 'Отправлено в черновики TikTok — откройте приложение TikTok, чтобы опубликовать', { description: r.url ?? r.id })
    } catch (err) {
      if (!abort.current?.signal.aborted) toast.error(`Публикация: ${String(err)}`)
    } finally {
      setBusy(null)
      abort.current = null
    }
  }

  return (
    <div className="space-y-2">
      <Label>Заголовок</Label>
      <input className={input} maxLength={100} value={pub.title} onChange={(e) => setPub({ title: e.target.value }, null)} onBlur={() => setPub({}, 'Студия: заголовок')} />
      <Label>Описание</Label>
      <textarea rows={3} className="w-full resize-none rounded border bg-background px-2 py-1" value={pub.desc} onChange={(e) => setPub({ desc: e.target.value }, null)} onBlur={() => setPub({}, 'Студия: описание')} />
      <Label>Теги через запятую</Label>
      <input className={input} placeholder="монтаж, shorts" value={pub.tags} onChange={(e) => setPub({ tags: e.target.value }, null)} onBlur={() => setPub({}, 'Студия: теги')} />

      {busy && (
        <div className="space-y-1 rounded border p-2">
          <div className="text-[11px]">
            {busy.what} {busy.p > 0 && `— ${Math.round(busy.p * 100)}%`}
          </div>
          <div className="h-1.5 overflow-hidden rounded bg-muted">
            <div className="h-full bg-primary" style={{ width: `${busy.p * 100}%` }} />
          </div>
          {abort.current && (
            <button className={btn} onClick={() => abort.current?.abort()}>
              Отмена рендера
            </button>
          )}
        </div>
      )}

      {PROVIDERS.map((pr) => {
        const a = acc[pr.id]
        return (
          <div key={pr.id} className="space-y-1 rounded border p-2">
            <div className="flex items-center justify-between">
              <span className="font-medium">{pr.label}</span>
              {a && (
                <button className="flex items-center gap-1 text-[10px] text-muted-foreground hover:text-foreground" onClick={() => logout(pr.id)}>
                  <LogOut className="size-3" /> выйти
                </button>
              )}
            </div>
            {a ? (
              <>
                <div className="text-[10px] text-muted-foreground">Аккаунт: {a.name || 'вход выполнен'}</div>
                <button className={cn(btn, 'bg-primary text-primary-foreground hover:bg-primary/90')} disabled={!!busy} onClick={() => upload(pr.id)}>
                  <Upload className="size-3.5" /> Рендер и загрузка {pr.dest}
                </button>
                {links[pr.id] && (
                  <button className="flex w-full items-center gap-1 truncate text-[10px] text-primary underline" onClick={() => void navigator.clipboard.writeText(links[pr.id]).then(() => toast.success('Ссылка скопирована'))}>
                    <Copy className="size-3 shrink-0" /> {links[pr.id]}
                  </button>
                )}
              </>
            ) : (
              <>
                <div className="text-[10px] leading-snug text-muted-foreground">
                  Нужно своё приложение: {pr.where}. Адрес возврата: <span className="select-all font-mono">{pr.redirect}</span>
                </div>
                <input className={input} placeholder={pr.key} value={keys[pr.id]?.id ?? ''} onChange={(e) => setKeys((k) => ({ ...k, [pr.id]: { id: e.target.value, secret: k[pr.id]?.secret ?? '' } }))} />
                <input className={input} type="password" placeholder={pr.secret} value={keys[pr.id]?.secret ?? ''} onChange={(e) => setKeys((k) => ({ ...k, [pr.id]: { id: k[pr.id]?.id ?? '', secret: e.target.value } }))} />
                <button className={btn} disabled={!!busy} onClick={() => login(pr.id)}>
                  <LogIn className="size-3.5" /> Войти через браузер
                </button>
              </>
            )}
          </div>
        )
      })}
      <div className="text-[10px] leading-snug text-muted-foreground">Ключи хранятся только на этом Mac (accounts.json в папке программы). Ролик загружается с вашего аккаунта напрямую, без посредников.</div>
    </div>
  )
}
