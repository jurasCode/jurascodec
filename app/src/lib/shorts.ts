// Студия Shorts: ролики — отрезки основного таймлайна, перекадрированные в 9:16 (1080×1920).
// Рендер: временный документ, где весь таймлайн — вложенный (nest) клип с Pan/Crop под вертикальный кадр,
// сверху — субтитры и баннер; дальше работает обычный рендер jurasCodec (умный путь, Pan/Crop, размытие).
// Авто-кадр (лицо/объект), распознавание речи и тексты баннера считаются на этом Mac (jcenc).

import type { AiProvider, BannerLayout, Doc, Fx, Generator, ShortBanner, ShortClip, ShortSub, SubStyleId, TLEvent, Track } from '@/store/types'
import { flatDoc } from '@/lib/flatten'
import { makeEvent, mediaById, rateOf, uid, useEditor } from '@/store/editor'
import { activeTracks } from '@/engine/renderInputs'
import { wordsToPhrases, type Word } from '@/lib/subtitles'

export const SHORT_W = 1080
export const SHORT_H = 1920

/** Сколько раз увеличить кадр проекта, чтобы он заполнил вертикальный кадр по высоте. */
export function coverScale(projW: number, projH: number) {
  // кадр проекта вписывается в 1080×1920 по ширине: его высота = 1080·h/w
  return SHORT_H / ((SHORT_W * projH) / projW)
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

/** Масштаб кадра в режиме «заполнить» и наибольший сдвиг вбок (в долях ширины вертикального кадра). */
function fillScale(c: ShortClip, projW: number, projH: number) {
  const s = coverScale(projW, projH) * Math.max(1, c.zoom)
  return { s, maxShift: Math.max(0, (s - 1) / 2) }
}

/** Фокус (−1…1), при котором точка x (0..1 по ширине кадра проекта) встаёт в центр вертикального кадра. */
export function focusFor(x: number, s: number, maxShift: number) {
  return maxShift > 0 ? clamp(((x - 0.5) * s) / maxShift, -1, 1) : 0
}

/** Положение главного в момент t ролика по авто-кадру (null — авто-кадра нет). */
export function trackAt(c: ShortClip, t: number): number | null {
  const tr = c.track
  if (!tr?.length) return null
  if (t <= tr[0].t) return tr[0].x
  for (let i = 1; i < tr.length; i++) {
    if (t <= tr[i].t) {
      const a = tr[i - 1]
      const b = tr[i]
      return a.x + ((b.x - a.x) * (t - a.t)) / Math.max(1e-6, b.t - a.t)
    }
  }
  return tr[tr.length - 1].x
}

/** Фокус ролика в момент t (с авто-кадром — по нему, иначе ручной). */
export function focusAt(c: ShortClip, t: number, projW: number, projH: number) {
  const x = trackAt(c, t)
  if (x === null) return clamp(c.focus, -1, 1)
  const { s, maxShift } = fillScale(c, projW, projH)
  return focusFor(x, s, maxShift)
}

/** Pan/Crop для режима «заполнить»: масштаб и сдвиг по фокусу (ключи по авто-кадру). */
export function fillMotion(c: ShortClip, projW: number, projH: number) {
  const { s, maxShift } = fillScale(c, projW, projH)
  return { x: -clamp(c.focus, -1, 1) * maxShift, y: 0, scale: s, rotation: 0 }
}

function fillKeys(c: ShortClip, projW: number, projH: number, tl: (t: number) => number, from = 0, to = Infinity) {
  const base = fillMotion(c, projW, projH)
  if (!c.track?.length) return [{ t: 0, ...base }]
  const { s, maxShift } = fillScale(c, projW, projH)
  const at = (t: number) => ({ t: Math.max(0, tl(t) - tl(from)), ...base, x: -focusAt(c, t, projW, projH) * maxShift })
  return [at(from), ...c.track.filter((p) => p.t > from + 0.01 && p.t < to).map((p) => ({ ...at(p.t), x: -focusFor(p.x, s, maxShift) * maxShift })), ...(to < Infinity ? [at(to)] : [])]
}

export function newShort(start: number, end: number, n: number): ShortClip {
  return { id: uid(), name: `Shorts ${n}`, start, end, mode: 'fill', focus: 0, zoom: 1, blur: 24 }
}

const track = (id: string, kind: 'video' | 'audio', name: string): Track => ({ id, kind, name, mute: false, solo: false, level: 1, pan: 0, color: '#333', height: 60 })

/** Реклама ролика: всегда со стоп-кадром (видео на паузе, пока идёт реклама и её озвучка). */
export function bannerOf(c: ShortClip): ShortBanner | null {
  const b = c.banner
  if (!b || b.dur <= 0) return null
  return { ...b, freeze: true, at: clamp(b.at, 0, c.end - c.start) }
}

/** Длительность готового ролика (стоп-кадр баннера удлиняет его). */
export function shortLength(c: ShortClip) {
  const b = bannerOf(c)
  return c.end - c.start + (b ? b.dur : 0)
}

/** Время ролика (без стоп-кадра) → время готового файла. */
export function shortToSource(c:ShortClip,t:number){
  const b=bannerOf(c)
  const time=clamp(t,0,shortLength(c))
  return c.start+(!b||time<=b.at?time:Math.max(b.at,time-b.dur))
}
export function sourceToShort(c:ShortClip,t:number){
  const b=bannerOf(c)
  const delta=clamp(t-c.start,0,c.end-c.start)
  return b&&delta>b.at?delta+b.dur:delta
}

function timeMap(c: ShortClip) {
  const b = bannerOf(c)
  if (!b) return (t: number) => t
  return (t: number) => (t < b.at ? t : t + b.dur)
}

// ---------------------------------------------------------------- шаблоны субтитров (как в CapCut)

export const SUB_STYLES: { id: SubStyleId; label: string }[] = [
  { id: 'yellow', label: 'Караоке' },
  { id: 'pill', label: 'Плашка слова' },
  { id: 'word', label: 'По слову' },
  { id: 'classic', label: 'Классика' },
  { id: 'neon', label: 'Неон' },
  { id: 'box', label: 'Подложка' },
]
export const DEFAULT_SUB_STYLE: SubStyleId = 'yellow'

/** Разбить текст фразы на слова (как их рисует титр). */
export const splitWords = (text: string) => text.split(/\s+/).filter(Boolean)

/** Начала слов фразы: распознанные, если число слов не менялось, иначе — поровну по длине слов. */
export function wordTimes(p: ShortSub): number[] {
  const ws = splitWords(p.text)
  if (p.words?.length === ws.length) return p.words
  const total = ws.reduce((a, w) => a + w.length + 1, 0) || 1
  let t = p.start
  return ws.map((w) => {
    const s = t
    t += ((p.end - p.start) * (w.length + 1)) / total
    return s
  })
}

/** Текст для экрана: без запятых и точек на концах слов (?! остаются), в верхнем регистре при upper; число слов не меняется. */
export function cleanSub(text: string, upper: boolean) {
  const ws = splitWords(text).map((w) => w.replace(/[,.;:…]+$/, '') || w)
  return ws.map((w) => (upper ? w.toUpperCase() : w)).join(' ')
}

/** Перенос по словам: строки не длиннее max символов, не больше 3 строк, ровнее по длине. */
export function wrapWords(text: string, max: number) {
  const ws = splitWords(text)
  const total = text.length
  const n = Math.min(3, Math.max(1, Math.ceil(total / max)))
  const target = total / n
  const lines: string[] = []
  let cur = ''
  for (const w of ws) {
    const next = cur ? `${cur} ${w}` : w
    if (cur && lines.length < n - 1 && (next.length > max || next.length > target * 1.15)) {
      lines.push(cur)
      cur = w
    } else cur = next
  }
  if (cur) lines.push(cur)
  return lines.join('\n')
}

const WORD_COLORS = ['#ffffff', '#ffe14d', '#4ade80']

/**
 * Генератор текста субтитра в шаблоне (над безопасной зоной снизу). words — начала слов от начала события,
 * idx — номер слова в ролике (у «По слову» цвета чередуются).
 */
export function subGen(style: SubStyleId, text: string, words?: number[], look?: { y: number; size: number }, idx = 0): Generator {
  const k = look?.size ?? 1
  const y = look?.y ?? 0.68
  const base: Generator = { type: 'text', color: '#ffffff', color2: '#000000', text, size: 0.046 * k, x: 0.5, y, align: 'center', bold: true, weight: 900, outline: 0.16, outlineColor: '#000000', shadow: true, font: 'system', lineHeight: 1.12, anim: 'pop', animDur: 0.18 }
  const big = (t: string, max: number) => wrapWords(cleanSub(t, true), max)
  switch (style) {
    case 'yellow':
      return { ...base, text: big(text, 13), words, hlColor: '#ffe14d', hlScale: 1.1 }
    case 'pill':
      return { ...base, text: big(text, 12), words, hlColor: '#16c75e', hlBox: true, hlScale: 1.05, outline: 0.14 }
    case 'word':
      return { ...base, text: cleanSub(text, true), color: WORD_COLORS[idx % WORD_COLORS.length], size: 0.078 * k, outline: 0.15, animDur: 0.16 }
    case 'neon':
      return { ...base, text: big(text, 13), color: '#e8feff', glow: '#00e5ff', outline: 0.05, outlineColor: '#00a3c4', shadow: false, weight: 800, words, hlColor: '#ff5ce1', hlScale: 1.08 }
    case 'box':
      return { ...base, text: wrapWords(cleanSub(text, false), 22), weight: 600, size: 0.036 * k, outline: 0, shadow: false, box: true, boxColor: 'rgba(0,0,0,0.68)', boxRadius: 0.28, lineHeight: 1.35, anim: 'fade', animDur: 0.12 }
    default:
      // классика: обычный регистр, плотная обводка, мягкое появление
      return { ...base, text: wrapWords(cleanSub(text, false), 20), weight: 700, size: 0.04 * k, outline: 0.11, anim: 'fade', animDur: 0.12 }
  }
}

/** Фразы → события субтитров ролика; «По слову» — каждое слово отдельно. Время — от начала ролика. */
export function subItems(c: ShortClip): { start: number; end: number; text: string; words?: number[] }[] {
  const subs = c.subs ?? []
  if ((c.subStyle ?? DEFAULT_SUB_STYLE) !== 'word') return subs.map((p) => ({ ...p, words: wordTimes(p) }))
  const out: { start: number; end: number; text: string }[] = []
  for (const p of subs) {
    const ws = splitWords(p.text)
    const ts = wordTimes(p)
    ws.forEach((w, i) => out.push({ start: ts[i], end: i + 1 < ts.length ? ts[i + 1] : p.end, text: w }))
  }
  return out
}

// ---------------------------------------------------------------- баннер

export const BANNER_LAYOUTS: { id: BannerLayout; label: string; hint: string }[] = [
  { id: 'card', label: 'Карточка', hint: 'Видео на паузе и темнеет, по центру — картинка, заголовок и кнопка' },
  { id: 'bar', label: 'Плашка', hint: 'Видео идёт дальше, снизу выезжает плашка с заголовком и кнопкой (без картинки)' },
  { id: 'full', label: 'На весь экран', hint: 'Картинка на весь кадр, крупный заголовок и кнопка' },
]

export const newBanner = (c: ShortClip, at?: number): ShortBanner => ({
  at: at ?? Math.min(3, (c.end - c.start) / 2),
  dur: 3,
  freeze: true,
  layout: 'card',
  title: 'Заголовок',
  subtitle: '',
  cta: 'Ссылка в описании',
  paid: true,
})

const T = { dim: '__sbd', img: '__sbi', title: '__sbt', sub: '__sbs', cta: '__sbc', paid: '__sbp', subs: '__ssub' }
/** Порядок слоёв поверх ролика, сверху вниз. */
const OVERLAY_ORDER = [T.subs, T.paid, T.cta, T.sub, T.title, T.img, T.dim]

function bannerEvents(b: ShortBanner): TLEvent[] {
  const ev = (trackId: string, extra: Partial<TLEvent>) => makeEvent({ trackId, kind: 'video', start: b.at, length: b.dur, ...extra })
  const text = (trackId: string, t: string, g: Partial<Generator>) =>
    ev(trackId, { name: t.slice(0, 30), gen: { type: 'text', color: '#ffffff', color2: '#000000', text: t, x: 0.5, align: 'center', bold: true, outline: 0, shadow: false, font: 'system', ...g } })
  const m = mediaById(b.mediaId ?? null)
  const hasMedia = !!m && (m.kind === 'image' || m.kind === 'video')
  // если рекламное видео короче озвучки — мягко подгоняем скорость, чтобы не оборвалось в чёрный экран
  const vidRate = m?.kind === 'video' && m.duration > 0.2 && m.duration < b.dur ? Math.max(0.25, m.duration / b.dur) : undefined
  const layout = b.layout ?? 'card'
  const out: TLEvent[] = []
  const pop = { anim: 'zoom' as const, animDur: 0.25 }
  if (layout === 'card') {
    out.push(ev(T.dim, { name: 'затемнение', level: 0.6, gen: { type: 'solid', color: '#000000', color2: '#000000', text: '' } }))
    if (hasMedia)
      out.push(
        ev(T.img, {
          name: m!.kind === 'video' ? 'видео рекламы' : 'картинка',
          mediaId: m!.id,
          fadeIn: 0.15,
          ...(vidRate ? { rate: vidRate } : {}),
          panCrop: [{ t: 0, x: 0, y: -0.13, scale: 0.66, rotation: 0 }],
        }),
      )
    const ty = hasMedia ? 0.6 : 0.42
    if (b.title) out.push(text(T.title, b.title, { size: 0.05, y: ty, ...pop, shadow: true }))
    if (b.subtitle) out.push(text(T.sub, b.subtitle, { size: 0.03, y: ty + 0.06, bold: false, color: '#e5e5e5' }))
    if (b.cta) out.push(text(T.cta, b.cta, { size: 0.032, y: ty + 0.125, box: true, boxColor: '#fe2c55', anim: 'slide', animDur: 0.35 }))
  } else if (layout === 'bar') {
    // плашка над подписью ролика: белая карточка с заголовком, под ней кнопка; видео идёт дальше
    const slide = { anim: 'slide' as const, animDur: 0.3 }
    if (b.title) out.push(text(T.title, b.title, { size: 0.036, y: 0.6, color: '#111111', box: true, boxColor: '#ffffff', ...slide }))
    if (b.subtitle) out.push(text(T.sub, b.subtitle, { size: 0.024, y: 0.648, bold: false, color: '#111111', box: true, boxColor: 'rgba(255,255,255,0.85)', ...slide }))
    if (b.cta) out.push(text(T.cta, b.cta, { size: 0.028, y: b.subtitle ? 0.7 : 0.66, box: true, boxColor: '#fe2c55', ...slide }))
  } else {
    out.push(ev(T.dim, { name: 'фон', gen: { type: 'gradient', color: '#1e1b4b', color2: '#831843', text: '' } }))
    if (hasMedia)
      out.push(
        ev(T.img, {
          name: m!.kind === 'video' ? 'видео рекламы' : 'картинка',
          mediaId: m!.id,
          fadeIn: 0.15,
          ...(vidRate ? { rate: vidRate } : {}),
          panCrop: [{ t: 0, x: 0, y: 0, scale: m!.width && m!.height ? Math.max(1, (16 / 9) * (m!.width / m!.height)) : 1.78, rotation: 0 }],
        }),
      )
    if (b.title) out.push(text(T.title, b.title, { size: 0.06, y: 0.56, ...pop, outline: 0.1, shadow: true }))
    if (b.subtitle) out.push(text(T.sub, b.subtitle, { size: 0.032, y: 0.63, bold: false, outline: 0.1 }))
    if (b.cta) out.push(text(T.cta, b.cta, { size: 0.036, y: 0.71, box: true, boxColor: '#fe2c55', anim: 'slide', animDur: 0.35 }))
  }
  if (b.paid) out.push(text(T.paid, 'Реклама', { size: 0.02, x: 0.07, y: 0.095, align: 'left', bold: false, box: true, boxColor: 'rgba(0,0,0,0.6)' }))
  return out
}

/**
 * Слои поверх ролика (субтитры и баннер). freeze — с учётом стоп-кадра (время готового файла);
 * без него — время ролика как на таймлайне (так их показывает превью Студии).
 */
export function overlayEvents(c: ShortClip, freeze = true): { tracks: Track[]; events: TLEvent[] } {
  const len = c.end - c.start
  void len
  const b0 = bannerOf(c)
  const b = b0 && !freeze ? { ...b0, freeze: false } : b0
  const tl = freeze ? timeMap(c) : (t: number) => t
  const events: TLEvent[] = b ? bannerEvents(b) : []
  const style = c.subStyle ?? DEFAULT_SUB_STYLE
  let idx = 0
  const sub = (st: number, en: number, p: { text: string; words?: number[] }, shift: number) => {
    if (en - st < 0.05) return
    const words = p.words?.map((w) => Math.max(0, w + shift - st))
    events.push(makeEvent({ trackId: T.subs, kind: 'video', start: st, length: en - st, name: p.text.slice(0, 40), gen: subGen(style, p.text, words, c.subLook, idx) }))
  }
  for (const p of subItems(c)) {
    idx++
    // пока идёт реклама, субтитры прячутся
    if (!b || p.end <= b.at || (!b.freeze && p.start >= b.at + b.dur)) sub(p.start, p.end, p, 0)
    else if (b.freeze) {
      // фраза, прерванная стоп-кадром, договаривается после него
      if (p.start < b.at) sub(p.start, b.at, p, 0)
      sub(Math.max(tl(p.start), b.at + b.dur), tl(p.end), p, b.dur)
    } else {
      if (p.start < b.at) sub(p.start, b.at, p, 0)
      if (p.end > b.at + b.dur) sub(Math.max(p.start, b.at + b.dur), p.end, p, 0)
    }
  }
  const used = new Set(events.map((e) => e.trackId))
  return { tracks: OVERLAY_ORDER.filter((id) => used.has(id)).map((id) => track(id, 'video', id === T.subs ? 'Субтитры' : 'Баннер')), events }
}

// ---------------------------------------------------------------- документ ролика

/** Временный документ ролика: таймлайн проекта как вложенный клип в вертикальном кадре + субтитры и баннер. */
export function shortDoc(doc: Doc, c: ShortClip, projW: number, projH: number): Doc {
  const len = c.end - c.start
  const full = '__short_full__'
  const bg = '__short_bg__'
  // Видеособытие может само содержать вложенные аудиодорожки. Убираем их и у фона, и у стоп-кадра.
  const flat = flatDoc(doc)
  const nests = {
    ...(doc.nests ?? {}),
    [full]: { id: full, name: c.name, tracks: doc.tracks, events: doc.events },
    // фон и стоп-кадр — только видео, без звука (иначе звук задвоится или растянется)
    [bg]: { id: bg, name: 'фон', tracks: flat.tracks.filter((t) => t.kind === 'video'), events: flat.events.filter((e) => e.kind === 'video') },
  }
  const b = bannerOf(c)
  const tl = timeMap(c)
  // куски ролика: до баннера, стоп-кадр, после (без стоп-кадра — один кусок)
  const segs: { at: number; len: number; from: number; freeze: boolean }[] = []
  if (b?.freeze) {
    if (b.at > 0.01) segs.push({ at: 0, len: b.at, from: 0, freeze: false })
    segs.push({ at: b.at, len: b.dur, from: Math.max(0,Math.min(b.at, len - 0.04)), freeze: true })
    if (len - b.at > 0.01) segs.push({ at: b.at + b.dur, len: len - b.at, from: b.at, freeze: false })
  } else segs.push({ at: 0, len, from: 0, freeze: false })

  const tracks: Track[] = [track('__sv1', 'video', 'Ролик')]
  const events: TLEvent[] = []
  const layer = (trackId: string, nestId: string, motion: (sg: (typeof segs)[0]) => TLEvent['panCrop'], fx: Fx[] = []) => {
    for (const sg of segs)
      events.push({
        ...makeEvent({ trackId, kind: 'video', start: sg.at, length: sg.len }),
        // стоп-кадр: видео без звука почти стоит на месте
        nestId: sg.freeze ? bg : nestId,
        offset: c.start + sg.from,
        name: c.name,
        fx,
        ...(sg.freeze ? { rate: 1e-6 } : {}),
        panCrop: motion(sg),
      })
  }
  if (c.mode === 'fill') {
    layer('__sv1', full, (sg) => (sg.freeze ? [{ t: 0, ...fillMotion({ ...c, focus: focusAt(c, sg.from, projW, projH) }, projW, projH) }] : fillKeys(c, projW, projH, tl, sg.from, sg.from + sg.len)))
  } else {
    layer('__sv1', full, () => (c.zoom > 1 ? [{ t: 0, x: 0, y: 0, scale: c.zoom, rotation: 0 }] : undefined))
    if (c.mode === 'blur') {
      tracks.push(track('__sv2', 'video', 'Фон'))
      const fx: Fx[] = [
        { id: 'sb', type: 'blur', amount: Math.max(0, c.blur) },
        { id: 'sd', type: 'brightness', amount: 0.75 },
      ]
      layer('__sv2', bg, () => [{ t: 0, x: 0, y: 0, scale: coverScale(projW, projH) * 1.05, rotation: 0 }], fx)
    }
  }
  const ov = overlayEvents(c)
  events.push(...ov.events)
  // озвучка рекламы — на своей звуковой дорожке, пока видео стоит
  const vm = b?.voice?.mediaId ? mediaById(b.voice.mediaId) : null
  if (b && vm && b.dur>.15) {
    tracks.push(track('__sva', 'audio', 'Озвучка'))
    events.push(makeEvent({ trackId: '__sva', kind: 'audio', start: b.at + 0.15, length: Math.min(vm.duration || b.dur, b.dur - 0.15), mediaId: vm.id, name: 'озвучка' }))
  }
  // фоновый звук сгенерированного рекламного видео: тихий фон под диктором (или обычная громкость, если диктора нет)
  const bm = b?.mediaId ? mediaById(b.mediaId) : null
  if (b && bm?.kind === 'video' && bm.hasAudio && (b.layout ?? 'card') !== 'bar') {
    const rate = bm.duration > 0.2 && bm.duration < b.dur ? Math.max(0.25, bm.duration / b.dur) : undefined
    tracks.push(track('__svab', 'audio', 'Фон рекламы'))
    events.push(
      makeEvent({
        trackId: '__svab',
        kind: 'audio',
        start: b.at,
        length: b.dur,
        mediaId: bm.id,
        name: 'фон рекламы',
        level: vm ? 0.14 : 0.75,
        fadeIn: 0.2,
        fadeOut: 0.25,
        ...(rate ? { rate } : {}),
      }),
    )
  }
  return { tracks: [...ov.tracks, ...tracks], events, markers: [], regions: [], nests, buses: doc.buses }
}

/** Отрендерить ролик в файл 1080×1920 напрямую из временного документа (основной проект не трогается). */
export async function renderShort(c: ShortClip, outPath: string, quality: 'low' | 'medium' | 'high', onProgress: (p: number) => void, signal: AbortSignal) {
  const s = useEditor.getState()
  const ex = await import('@/engine/export')
  if (s.playing) (await import('@/engine/player')).player.stop()
  signal.throwIfAborted()
  if (s.sessionId !== useEditor.getState().sessionId || s.doc !== useEditor.getState().doc) throw new Error('Проект изменился во время подготовки ролика')
  return ex.exportJurasCodec(
    {
      exclusive: true,
      preset: 'jurascodec',
      quality,
      scale: 1,
      range: { start: 0, end: shortLength(c) },
      audio: true,
      signal,
      onProgress: (p) => onProgress(p),
      doc: shortDoc(s.doc, c, s.project.width, s.project.height),
      project: { ...s.project, width: SHORT_W, height: SHORT_H },
    },
    outPath,
  )
}

/** Безопасное имя файла из названия ролика. */
export const shortFileName = (c: ShortClip) => `${c.name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Shorts'}.mp4`

// ---------------------------------------------------------------- этап 2: авто-кадр

/** Верхнее видимое видео-событие из файла в момент t (для поиска лица). */
export function topVideoAt(doc: Doc, t: number) {
  const enabled = activeTracks(doc)
  for (const tr of doc.tracks) {
    if (tr.kind !== 'video' || !enabled.has(tr.id)) continue
    const e = doc.events.find((x) => !x.mute && x.trackId === tr.id && x.kind === 'video' && t >= x.start && t < x.start + x.length)
    if (!e) continue
    const m = mediaById(e.mediaId)
    if (m?.kind === 'video' && m.path && !e.reverse && !e.speedEnv?.length) return { e, m }
    if (e.gen || e.nestId || m) return null // сверху что-то другое — его не анализируем
  }
  return null
}

/** Сгладить путь камеры: медиана, мёртвая зона и плавное догоняние, затем ключи не чаще 0,5 с. */
export function smoothPath(pts: { t: number; x: number }[]): { t: number; x: number }[] {
  if (!pts.length) return []
  const med = pts.map((p, i) => {
    const w = pts.slice(Math.max(0, i - 2), i + 3).map((q) => q.x).sort((a, b) => a - b)
    return { t: p.t, x: w[w.length >> 1] }
  })
  const out: { t: number; x: number }[] = []
  let cam = med[0].x
  let target = cam
  for (let i = 0; i < med.length; i++) {
    const p = med[i]
    const dt = i ? p.t - med[i - 1].t : 0
    if (Math.abs(p.x - target) > 0.06 || dt > 1) target = p.x // мелкие движения головы не дёргают кадр
    if (dt > 1) cam = target // склейка: сразу на новое место
    else cam += (target - cam) * (1 - Math.exp(-dt / 0.45))
    out.push({ t: p.t, x: cam })
  }
  const keys = [out[0]]
  for (const p of out.slice(1)) {
    const last = keys[keys.length - 1]
    if (p.t - last.t >= 0.5 && Math.abs(p.x - last.x) > 0.004) keys.push(p)
  }
  if (keys[keys.length - 1] !== out[out.length - 1]) keys.push(out[out.length - 1])
  return keys
}

/** Найти лицо (или главный объект) по всему ролику: точки {t от начала ролика, x 0..1 по ширине кадра проекта}. */
export async function analyzeTrack(c: ShortClip, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<{ t: number; x: number }[]> {
  const { invoke } = await import('@tauri-apps/api/core')
  const s = useEditor.getState()
  const pw = s.project.width
  const ph = s.project.height
  // куски ролика по верхнему видео-событию
  const runs: { e: TLEvent; m: NonNullable<ReturnType<typeof mediaById>>; a: number; b: number }[] = []
  for (let t = c.start; t < c.end; t += 0.25) {
    const hit = topVideoAt(s.doc, t)
    const last = runs[runs.length - 1]
    if (hit && last && last.e.id === hit.e.id && Math.abs(last.b - t) < 0.3) last.b = Math.min(c.end, t + 0.25)
    else if (hit) runs.push({ ...hit, a: t, b: Math.min(c.end, t + 0.25) })
  }
  const pts: { t: number; x: number }[] = []
  for (let i = 0; i < runs.length; i++) {
    signal?.throwIfAborted()
    const { e, m, a, b } = runs[i]
    const r = rateOf(e)
    const from = e.offset + (a - e.start) * r
    const raw = await invoke<string>('jc_track', { path: m.path, from, dur: (b - a) * r })
    const res = JSON.parse(raw) as { t: number[]; x: number[]; k: number[] }
    // файл вписан в кадр проекта по ширине или высоте
    const dispW = m.width && m.height ? Math.min(1, (ph * m.width) / m.height / pw) : 1
    for (let j = 0; j < res.t.length; j++) {
      if (res.k[j] === 2) continue // ничего не найдено — держим прежнее место
      const t = a + (res.t[j] - from) / r - c.start
      pts.push({ t, x: 0.5 + (res.x[j] - 0.5) * dispW })
    }
    onProgress?.((i + 1) / runs.length)
  }
  return smoothPath(pts.sort((p, q) => p.t - q.t))
}

// ---------------------------------------------------------------- этап 3: субтитры ролика

async function tempPath(name: string) {
  const { appCacheDir } = await import('@tauri-apps/api/path')
  return `${await appCacheDir()}/${name}`
}

async function saveBytes(path: string, data: Uint8Array) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('save_file', data, { headers: { 'x-path': encodeURIComponent(path) } })
}

/** Распознать речь ролика (сведённый звук отрезка) → фразы под вертикальный кадр, время от начала ролика. */
export async function transcribeShort(c: ShortClip, signal: AbortSignal) {
  const { mixAudio } = await import('@/engine/export')
  const { encodeWav } = await import('@/lib/exchange')
  const { invoke } = await import('@tauri-apps/api/core')
  const buf = await mixAudio(c.start, c.end, 16000, signal)
  if (!buf) throw new Error('в отрезке нет звука')
  const path = await tempPath(`short-${c.id}.wav`)
  await saveBytes(path, new Uint8Array(await encodeWav(buf).arrayBuffer()))
  const raw = await invoke<string>('jc_transcribe', { path, from: 0, dur: c.end - c.start, locale: 'ru-RU' })
  signal.throwIfAborted()
  const res = JSON.parse(raw) as { words: Word[]; text: string }
  // как в CapCut: короткие фразы по 2–5 слов; начала слов — для подсветки текущего слова
  const phrases: ShortSub[] = wordsToPhrases(res.words, 16, 2.4)
  let wi = 0
  for (const p of phrases) {
    const n = splitWords(p.text).length
    p.words = res.words.slice(wi, wi + n).map((w) => w.t)
    wi += n
  }
  return { phrases, text: res.text }
}

// ---------------------------------------------------------------- этап 4: подсказка фрагментов

/**
 * Подсказать фрагменты 20–60 с: громкость сведённого звука окнами по 0,1 с, паузы — места разреза.
 * Оценка: сколько в фрагменте речи (не тишины) и насколько он живой (громкость и её перепады).
 */
export async function suggestFragments(signal: AbortSignal, onProgress?: (p: number) => void, count = 5) {
  const { mixAudioWindows } = await import('@/engine/export')
  const { projectEnd } = await import('@/store/editor')
  const end = projectEnd()
  if (end < 15) throw new Error('проект короче 15 секунд')
  const sr = 8000
  const hop = sr / 10
  const env: number[] = []
  let done = 0
  await mixAudioWindows(0, end, sr, signal, (L, R) => {
    for (let i = 0; i + hop <= L.length; i += hop) {
      let e = 0
      for (let j = i; j < i + hop; j++) e += (L[j] * L[j] + R[j] * R[j]) / 2
      env.push(Math.sqrt(e / hop))
    }
    done += L.length / sr
    onProgress?.(Math.min(1, done / end))
  })
  return pickFragments(env, 0.1, end, count)
}

/** Выбор фрагментов по огибающей громкости (шаг dt с). Отдельно — для тестов. */
export function pickFragments(env: number[], dt: number, end: number, count = 5) {
  const db = env.map((v) => 20 * Math.log10(v + 1e-5))
  const sorted = [...db].sort((a, b) => a - b)
  const floor = sorted[Math.floor(sorted.length * 0.15)]
  const peak = sorted[Math.floor(sorted.length * 0.95)]
  const thr = floor + (peak - floor) * 0.3
  const active = db.map((v) => v > thr)
  // места разреза: середины пауз от 0,3 с, плюс начало и конец
  const cuts = [0]
  for (let i = 0; i < active.length; ) {
    if (active[i]) {
      i++
      continue
    }
    let j = i
    while (j < active.length && !active[j]) j++
    if ((j - i) * dt >= 0.3) cuts.push(((i + j) / 2) * dt)
    i = j
  }
  cuts.push(end)
  const cand: { start: number; end: number; score: number }[] = []
  for (let a = 0; a < cuts.length; a++)
    for (let b = a + 1; b < cuts.length; b++) {
      const len = cuts[b] - cuts[a]
      if (len < 20) continue
      if (len > 60) break
      const i0 = Math.round(cuts[a] / dt)
      const i1 = Math.min(db.length, Math.round(cuts[b] / dt))
      let act = 0
      let sum = 0
      let flux = 0
      for (let i = i0; i < i1; i++) {
        act += active[i] ? 1 : 0
        sum += db[i]
        if (i > i0) flux += Math.abs(db[i] - db[i - 1])
      }
      const n = Math.max(1, i1 - i0)
      // речь без провалов, громче среднего, с живой интонацией; лёгкий плюс фрагментам ~35 с
      const score = (act / n) * 2 + (sum / n - floor) / Math.max(1, peak - floor) + Math.min(1, flux / n / 6) * 0.5 - Math.abs(len - 35) / 120
      cand.push({ start: cuts[a], end: cuts[b], score })
    }
  cand.sort((p, q) => q.score - p.score)
  const out: typeof cand = []
  for (const x of cand) {
    if (out.length >= count) break
    if (out.some((o) => x.start < o.end && x.end > o.start)) continue
    out.push(x)
  }
  return out.sort((p, q) => p.start - q.start)
}

// ---------------------------------------------------------------- генерация рекламы: Gemini, ChatGPT или этот Mac

/** Ключ ChatGPT сохранён? Возвращает последние 4 символа ключа или null. */
export async function aiKeyStatus(): Promise<string | null> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string | null>('ai_key_status')
}

export async function aiKeySet(key: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('ai_key_set', { key })
}

/** Ключ Google Gemini сохранён? Возвращает последние 4 символа ключа или null. */
export async function geminiKeyStatus(): Promise<string | null> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string | null>('gemini_key_status')
}

export async function geminiKeySet(key: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('gemini_key_set', { key })
}

export interface AdText {
  title: string
  subtitle: string
  cta: string
  voice: string
}

/** Тексты рекламы и озвучки: выбранный ИИ (Gemini / ChatGPT / Apple Intelligence на Mac). */
export async function genAdText(about: string, provider: AiProvider = 'gemini'): Promise<AdText> {
  const { invoke } = await import('@tauri-apps/api/core')
  const cmd = provider === 'gemini' ? 'jc_gem_text' : provider === 'openai' ? 'jc_ai_text' : 'jc_gen_text'
  const r = JSON.parse(await invoke<string>(cmd, { about })) as Partial<AdText>
  return { title: r.title ?? about, subtitle: r.subtitle ?? '', cta: r.cta ?? 'Подробнее', voice: r.voice ?? '' }
}

/** Картинка рекламы → PNG в кэше (Gemini Nano Banana 2.1, ChatGPT gpt-image-1 или Image Playground). */
export async function genAdImage(about: string, provider: AiProvider = 'gemini') {
  const { invoke } = await import('@tauri-apps/api/core')
  const out = await tempPath(`banner-${uid()}.png`)
  if (provider === 'gemini') await invoke('jc_gem_image', { about, out })
  else if (provider === 'openai') await invoke('jc_ai_image', { about, out })
  else await invoke('jc_gen_image', { prompt: about, style: 'illustration', out })
  return out
}

/** Вертикальное рекламное видео 9:16 → MP4 в кэше (Gemini Omni 1.2 Flash, 3–15 с). */
export async function genAdVideo(about: string, dur = 8) {
  const { invoke } = await import('@tauri-apps/api/core')
  const out = await tempPath(`banner-${uid()}.mp4`)
  const realDur = await invoke<number>('jc_gem_video', { about, dur: Math.max(3, Math.min(15, Math.round(dur))), out })
  return { path: out, dur: realDur }
}

/** Озвучка текста → WAV в кэше; engine: gemini (Gemini 3.8 TTS), openai (ChatGPT) или mac (системный голос). */
export async function genVoice(text: string, engine: AiProvider, voice?: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  const out = await tempPath(`voice-${uid()}.wav`)
  const dur = await invoke<number>('jc_tts', { text, out, engine, voice: voice ?? null })
  return { path: out, dur }
}

/** Голоса Gemini 3.8 TTS для озвучки. */
export const GEMINI_VOICES: { id: string; label: string }[] = [
  { id: 'Kore', label: 'Коре (женский, уверенный)' },
  { id: 'Aoede', label: 'Аойда (женский, лёгкий)' },
  { id: 'Leda', label: 'Леда (женский, мягкий)' },
  { id: 'Puck', label: 'Пак (мужской, бодрый)' },
  { id: 'Fenrir', label: 'Фенрир (мужской, энергичный)' },
  { id: 'Charon', label: 'Харон (мужской, глубокий)' },
  { id: 'Orus', label: 'Орус (мужской, деловой)' },
  { id: 'Zephyr', label: 'Зефир (яркий, живой)' },
]

/** Голоса ChatGPT для озвучки. */
export const GPT_VOICES: { id: string; label: string }[] = [
  { id: 'nova', label: 'Нова (женский, бодрый)' },
  { id: 'shimmer', label: 'Шиммер (женский, мягкий)' },
  { id: 'coral', label: 'Корал (женский, тёплый)' },
  { id: 'onyx', label: 'Оникс (мужской, низкий)' },
  { id: 'echo', label: 'Эхо (мужской)' },
  { id: 'ash', label: 'Эш (мужской, энергичный)' },
]
