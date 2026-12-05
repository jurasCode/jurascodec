// Студия Shorts: ролики — отрезки основного таймлайна, перекадрированные в 9:16 (1080×1920).
// Рендер: временный документ, где весь таймлайн — вложенный (nest) клип с Pan/Crop под вертикальный кадр,
// сверху — субтитры и баннер; дальше работает обычный рендер jurasCodec (умный путь, Pan/Crop, размытие).
// Авто-кадр (лицо/объект), распознавание речи и тексты баннера считаются на этом Mac (jcenc).

import type { Doc, Fx, Generator, ShortBanner, ShortClip, SubStyleId, TLEvent, Track } from '@/store/types'
import { makeEvent, mediaById, rateOf, uid, useEditor } from '@/store/editor'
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

/** Длительность готового ролика (стоп-кадр баннера удлиняет его). */
export function shortLength(c: ShortClip) {
  const b = c.banner
  return c.end - c.start + (b?.freeze ? b.dur : 0)
}

/** Время ролика (без стоп-кадра) → время готового файла. */
function timeMap(c: ShortClip) {
  const b = c.banner
  if (!b?.freeze) return (t: number) => t
  return (t: number) => (t < b.at ? t : t + b.dur)
}

// ---------------------------------------------------------------- шаблоны субтитров

export const SUB_STYLES: { id: SubStyleId; label: string }[] = [
  { id: 'classic', label: 'Классика' },
  { id: 'yellow', label: 'Жёлтый акцент' },
  { id: 'box', label: 'Плашка' },
  { id: 'neon', label: 'Неон' },
  { id: 'word', label: 'Крупно по слову' },
]

/** Генератор текста субтитра в шаблоне (над безопасной зоной снизу). */
export function subGen(style: SubStyleId, text: string): Generator {
  const base: Generator = { type: 'text', color: '#ffffff', color2: '#000000', text, size: 0.036, x: 0.5, y: 0.7, align: 'center', bold: true, outline: 0.12, outlineColor: '#000000' }
  switch (style) {
    case 'yellow':
      return { ...base, color: '#ffe11a', outline: 0.14, shadow: true }
    case 'box':
      return { ...base, outline: 0, box: true, boxColor: '#000000', bold: false, size: 0.032 }
    case 'neon':
      return { ...base, color: '#9cf6ff', outline: 0.1, outlineColor: '#0a4bff', shadow: true }
    case 'word':
      return { ...base, text: text.toUpperCase(), size: 0.062, outline: 0.14, y: 0.66, anim: 'zoom', animDur: 0.12 }
    default:
      return base
  }
}

/** Фразы → события субтитров ролика; «Крупно по слову» — каждое слово отдельно (время слов делится по длине). */
export function subItems(c: ShortClip): { start: number; end: number; text: string }[] {
  const subs = c.subs ?? []
  if ((c.subStyle ?? 'classic') !== 'word') return subs
  const out: { start: number; end: number; text: string }[] = []
  for (const p of subs) {
    const words = p.text.split(/\s+/).filter(Boolean)
    const total = words.reduce((a, w) => a + w.length + 1, 0)
    let t = p.start
    for (const w of words) {
      const d = ((p.end - p.start) * (w.length + 1)) / total
      out.push({ start: t, end: t + d, text: w.replace(/[,.;:]+$/, '') })
      t += d
    }
  }
  return out
}

// ---------------------------------------------------------------- баннер

export const newBanner = (c: ShortClip): ShortBanner => ({
  at: Math.min(3, (c.end - c.start) / 2),
  dur: 3,
  freeze: true,
  title: '',
  subtitle: '',
  cta: 'Ссылка в описании',
  paid: true,
})

function bannerEvents(b: ShortBanner, ids: { dim: string; img: string; txt: string }): TLEvent[] {
  const ev = (trackId: string, extra: Partial<TLEvent>) => makeEvent({ trackId, kind: 'video', start: b.at, length: b.dur, ...extra })
  const out: TLEvent[] = [ev(ids.dim, { name: 'затемнение', level: 0.55, gen: { type: 'solid', color: '#000000', color2: '#000000', text: '' } })]
  const m = mediaById(b.mediaId ?? null)
  const img = !!m && m.kind === 'image'
  if (img) out.push(ev(ids.img, { name: 'картинка', mediaId: m!.id, fadeIn: 0.15, panCrop: [{ t: 0, x: 0, y: -0.14, scale: 0.62, rotation: 0 }] }))
  const ty = img ? 0.6 : 0.42
  const text = (t: string, g: Partial<Generator>) => ev(ids.txt, { name: t.slice(0, 30), fadeIn: 0.15, gen: { type: 'text', color: '#ffffff', color2: '#000000', text: t, x: 0.5, align: 'center', bold: true, outline: 0.08, outlineColor: '#000000', ...g } })
  if (b.title) out.push(text(b.title, { size: 0.05, y: ty, anim: 'zoom', animDur: 0.25 }))
  if (b.subtitle) out.push({ ...text(b.subtitle, { size: 0.03, y: ty + 0.06, bold: false }), trackId: ids.txt + 's' })
  if (b.cta) out.push({ ...text(b.cta, { size: 0.032, y: ty + 0.125, box: true, boxColor: '#e11d48', outline: 0 }), trackId: ids.txt + 'c' })
  if (b.paid) out.push({ ...text('Реклама', { size: 0.02, x: 0.07, y: 0.095, align: 'left', bold: false, box: true, boxColor: '#000000', outline: 0 }), trackId: ids.txt + 'p' })
  return out
}

// ---------------------------------------------------------------- документ ролика

/** Временный документ ролика: таймлайн проекта как вложенный клип в вертикальном кадре + субтитры и баннер. */
export function shortDoc(doc: Doc, c: ShortClip, projW: number, projH: number): Doc {
  const len = c.end - c.start
  const full = '__short_full__'
  const bg = '__short_bg__'
  const nests = {
    ...(doc.nests ?? {}),
    [full]: { id: full, name: c.name, tracks: doc.tracks, events: doc.events },
    // фон и стоп-кадр — только видео, без звука (иначе звук задвоится или растянется)
    [bg]: { id: bg, name: 'фон', tracks: doc.tracks.filter((t) => t.kind === 'video'), events: doc.events.filter((e) => e.kind === 'video') },
  }
  const b = c.banner && c.banner.dur > 0 ? { ...c.banner, at: clamp(c.banner.at, 0, len) } : null
  const tl = timeMap(c)
  // куски ролика: до баннера, стоп-кадр, после (без стоп-кадра — один кусок)
  const segs: { at: number; len: number; from: number; freeze: boolean }[] = []
  if (b?.freeze) {
    if (b.at > 0.01) segs.push({ at: 0, len: b.at, from: 0, freeze: false })
    segs.push({ at: b.at, len: b.dur, from: Math.min(b.at, len - 0.04), freeze: true })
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
        ...(sg.freeze ? { rate: 1e-4 } : {}),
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
  // сверху вниз: субтитры, тексты баннера, картинка, затемнение, ролик
  const top: Track[] = []
  if (b) {
    const ids = { dim: '__sbd', img: '__sbi', txt: '__sbt' }
    const bev = bannerEvents(b, ids)
    for (const id of [ids.txt + 'p', ids.txt + 'c', ids.txt + 's', ids.txt, ids.img, ids.dim]) if (bev.some((e) => e.trackId === id)) top.push(track(id, 'video', 'Баннер'))
    events.push(...bev)
  }
  const subs = subItems(c)
  if (subs.length) {
    top.unshift(track('__ssub', 'video', 'Субтитры'))
    const style = c.subStyle ?? 'classic'
    for (const p of subs) {
      // во время баннера субтитры не показываются
      const st = tl(p.start)
      const en = Math.min(tl(p.end), b && !b.freeze && p.start < b.at + b.dur && p.end > b.at ? b.at : Infinity)
      if (b?.freeze && p.start < b.at && p.end > b.at) {
        // фраза, прерванная стоп-кадром, договаривается после него
        events.push(makeEvent({ trackId: '__ssub', kind: 'video', start: st, length: b.at - st, name: p.text.slice(0, 40), gen: subGen(style, p.text) }))
        events.push(makeEvent({ trackId: '__ssub', kind: 'video', start: b.at + b.dur, length: tl(p.end) - b.at - b.dur, name: p.text.slice(0, 40), gen: subGen(style, p.text) }))
        continue
      }
      if (en - st < 0.05) continue
      events.push(makeEvent({ trackId: '__ssub', kind: 'video', start: st, length: en - st, name: p.text.slice(0, 40), gen: subGen(style, p.text) }))
    }
  }
  return { tracks: [...top, ...tracks], events, markers: [], regions: [], nests, buses: doc.buses }
}

/** Отрендерить ролик в файл 1080×1920. Документ проекта на время рендера подменяется и потом возвращается как был. */
export async function renderShort(c: ShortClip, outPath: string, quality: 'low' | 'medium' | 'high', onProgress: (p: number) => void, signal: AbortSignal) {
  const ex = await import('@/engine/export')
  const { setDocLocked } = await import('@/lib/projectFile')
  const s = useEditor.getState()
  const saved = { doc: s.doc, project: s.project, cursor: s.cursor, selectedIds: s.selectedIds }
  if (s.playing) (await import('@/engine/player')).player.stop()
  setDocLocked(true)
  try {
    useEditor.setState({ doc: shortDoc(s.doc, c, s.project.width, s.project.height), project: { ...s.project, width: SHORT_W, height: SHORT_H }, selectedIds: [] })
    return await ex.exportJurasCodec(
      { preset: 'jurascodec', quality, scale: 1, range: { start: 0, end: shortLength(c) }, audio: true, signal, onProgress: (p) => onProgress(p) },
      outPath,
    )
  } finally {
    useEditor.setState(saved)
    setDocLocked(false)
  }
}

/** Безопасное имя файла из названия ролика. */
export const shortFileName = (c: ShortClip) => `${c.name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Shorts'}.mp4`

// ---------------------------------------------------------------- этап 2: авто-кадр

/** Верхнее видимое видео-событие из файла в момент t (для поиска лица). */
function topVideoAt(doc: Doc, t: number) {
  for (const tr of doc.tracks) {
    if (tr.kind !== 'video' || tr.mute) continue
    const e = doc.events.find((x) => x.trackId === tr.id && x.kind === 'video' && t >= x.start && t < x.start + x.length)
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
export async function analyzeTrack(c: ShortClip, onProgress?: (p: number) => void): Promise<{ t: number; x: number }[]> {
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
  const res = JSON.parse(raw) as { words: Word[]; text: string }
  // узкий кадр: строки короче, фразы быстрее
  return { phrases: wordsToPhrases(res.words, 18, 3), text: res.text }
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

// ---------------------------------------------------------------- этап 5: генерация баннера на Mac

/** Тексты баннера по описанию (Apple Intelligence на этом Mac). */
export async function genBannerText(about: string): Promise<{ title: string; subtitle: string; cta: string }> {
  const { invoke } = await import('@tauri-apps/api/core')
  return JSON.parse(await invoke<string>('jc_gen_text', { about }))
}

/** Картинка баннера (Image Playground на этом Mac) → PNG в кэше, путь. */
export async function genBannerImage(prompt: string, style: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  const out = await tempPath(`banner-${uid()}.png`)
  await invoke('jc_gen_image', { prompt, style, out })
  return out
}
