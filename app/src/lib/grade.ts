// Профессиональная цветокоррекция клипа (эффект «grade»): все настройки сводятся в одну 3D-таблицу 33³.
// Её одинаково применяют превью на процессоре, превью на видеокарте и нативный рендер (как файл .cube),
// поэтому картинка в окне и в файле совпадает.
//
// Порядок, как в монтажных системах: входное преобразование (log → Rec.709) → баланс белого и экспозиция
// (в линейном свете) → колёса Offset/Lift/Gamma/Gain → контраст вокруг опорной точки → тени/света →
// насыщенность (по яркости) и вибрация → кривые → матовость (подъём чёрного) → сила эффекта.

import type { Fx } from '@/store/types'
import { curveTable, parseCurves, registerLut, wheelTint, type Lut3D } from '@/lib/curves'

export const GRADE_N = 33

export type GradeInput = 'rec709' | 'applelog' | 'slog3' | 'vlog' | 'logc3' | 'rec2020'
export const GRADE_INPUTS: { id: GradeInput; label: string }[] = [
  { id: 'rec709', label: 'Rec.709 (обычное видео)' },
  { id: 'applelog', label: 'Apple Log (iPhone 15 Pro и новее)' },
  { id: 'slog3', label: 'Sony S-Log3 / S-Gamut3.Cine' },
  { id: 'vlog', label: 'Panasonic V-Log / V-Gamut' },
  { id: 'logc3', label: 'ARRI LogC3 / AWG3 (EI 800)' },
  { id: 'rec2020', label: 'Rec.2020 SDR (широкий охват)' },
]

/** Числовые параметры грейда и значения по умолчанию. */
export const GRADE_DEF = {
  exposure: 0,
  temp: 0,
  tint: 0,
  contrast: 1,
  pivot: 0.435,
  sat: 1,
  vib: 0,
  hl: 0,
  sh: 0,
  shSat: 1,
  hlSat: 1,
  matte: 0,
  liftX: 0,
  liftY: 0,
  liftL: 0,
  gammaX: 0,
  gammaY: 0,
  gammaL: 0,
  gainX: 0,
  gainY: 0,
  gainL: 0,
  offX: 0,
  offY: 0,
  offL: 0,
}
export type GradeKey = keyof typeof GRADE_DEF
export type GradeParams = Partial<Record<GradeKey, number>> & { input?: GradeInput; pts?: string }

const num = (p: Record<string, number | string> | undefined, k: GradeKey) => {
  const v = p?.[k]
  return typeof v === 'number' && isFinite(v) ? v : GRADE_DEF[k]
}

// ---------------------------------------------------------------- входные преобразования (опубликованные формулы)

const LOG10 = (x: number) => Math.pow(10, x)
function decodeLog(x: number, kind: GradeInput): number {
  switch (kind) {
    case 'slog3': {
      // Sony S-Log3: 18 % серого = 420/1023
      const c = x * 1023
      return c >= 171.2102946929 ? LOG10((c - 420) / 261.5) * 0.19 - 0.01 : ((c - 95) * 0.01125) / (171.2102946929 - 95)
    }
    case 'vlog':
      return x < 0.181 ? (x - 0.125) / 5.6 : LOG10((x - 0.598206) / 0.241514) - 0.00873
    case 'logc3':
      return x > 5.367655 * 0.010591 + 0.092809 ? (LOG10((x - 0.385537) / 0.24719) - 0.052272) / 5.555556 : (x - 0.092809) / 5.367655
    case 'applelog': {
      const R0 = -0.05641088
      const c = 47.28711236
      const Pt = c * Math.pow(0.01 - R0, 2)
      if (x >= Pt) return Math.pow(2, (x - 0.69336945) / 0.08550479) - 0.00964052
      if (x >= 0) return Math.sqrt(x / c) + R0
      return R0
    }
    default:
      return x
  }
}

// охваты → Rec.709 (линейный свет)
const GAMUT: Partial<Record<GradeInput, number[]>> = {
  slog3: [1.6269474, -0.5401385, -0.0868089, -0.1785155, 1.4179409, -0.2394254, -0.0444361, -0.1959199, 1.2403560],
  vlog: [1.806576, -0.695697, -0.110879, -0.170090, 1.305955, -0.135865, -0.025206, -0.154468, 1.179674],
  logc3: [1.6175, -0.5373, -0.0802, -0.0706, 1.3346, -0.264, -0.0211, -0.227, 1.2481],
  applelog: [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187],
  rec2020: [1.6605, -0.5876, -0.0728, -0.1246, 1.1329, -0.0083, -0.0182, -0.1006, 1.1187],
}

/** Плёночная тональная кривая (аппроксимация ACES): сцена → экран без жёсткого клиппинга светов. */
const filmic = (x: number) => {
  x = Math.max(0, x) * 0.6
  return Math.min(1, (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14))
}

function inputTransform(c: number[], kind: GradeInput) {
  if (kind === 'rec709') return
  if (kind === 'rec2020') {
    // гамма та же, меняется только охват
    const l = c.map((v) => Math.pow(Math.max(0, v), 2.4))
    const m = GAMUT.rec2020!
    for (let i = 0; i < 3; i++) c[i] = Math.pow(Math.max(0, Math.min(1, m[i * 3] * l[0] + m[i * 3 + 1] * l[1] + m[i * 3 + 2] * l[2])), 1 / 2.4)
    return
  }
  const l = c.map((v) => decodeLog(v, kind))
  const m = GAMUT[kind]!
  for (let i = 0; i < 3; i++) c[i] = Math.pow(filmic(m[i * 3] * l[0] + m[i * 3 + 1] * l[1] + m[i * 3 + 2] * l[2]), 1 / 2.4)
}

// ---------------------------------------------------------------- сам грейд

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const luma = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

interface Prepared {
  input: GradeInput
  wb: number[]
  exp: number
  lift: number[]
  gamma: number[]
  gain: number[]
  off: number[]
  p: (k: GradeKey) => number
  curves: Float64Array[] | null
}

function prepare(params: Record<string, number | string> | undefined): Prepared {
  const p = (k: GradeKey) => num(params, k)
  const temp = p('temp')
  const tint = p('tint')
  // баланс белого: усиления каналов, общая яркость сохраняется
  const g = [1 + 0.32 * temp + 0.04 * tint, 1 - 0.18 * tint, 1 - 0.32 * temp + 0.04 * tint]
  const y = luma(g)
  const lt = wheelTint(p('liftX'), p('liftY'))
  const gt = wheelTint(p('gammaX'), p('gammaY'))
  const nt = wheelTint(p('gainX'), p('gainY'))
  const ot = wheelTint(p('offX'), p('offY'))
  const pts = params?.pts
  const cv = pts ? parseCurves(pts) : null
  return {
    input: (params?.input as GradeInput) || 'rec709',
    wb: g.map((v) => v / y),
    exp: Math.pow(2, p('exposure')),
    lift: [0, 1, 2].map((c) => p('liftL') * 0.25 + lt[c] * 0.1),
    gamma: [0, 1, 2].map((c) => Math.max(0.1, 1 + p('gammaL') * 0.6 + gt[c] * 0.25)),
    gain: [0, 1, 2].map((c) => Math.max(0, 1 + p('gainL') * 0.6 + nt[c] * 0.25)),
    off: [0, 1, 2].map((c) => p('offL') * 0.2 + ot[c] * 0.06),
    p,
    curves: cv ? [curveTable(cv.r), curveTable(cv.g), curveTable(cv.b), curveTable(cv.m)] : null,
  }
}

const tab = (t: Float64Array, v: number) => {
  const x = Math.min(1, Math.max(0, v)) * 255
  const i = Math.min(254, Math.floor(x))
  return t[i] + (t[i + 1] - t[i]) * (x - i)
}

/** Грейд одного цвета (0..1) на месте. */
function gradeColor(c: number[], P: Prepared) {
  const { p } = P
  inputTransform(c, P.input)
  // баланс белого и экспозиция — в линейном свете
  if (P.exp !== 1 || P.wb[0] !== 1 || P.wb[2] !== 1)
    for (let i = 0; i < 3; i++) c[i] = Math.pow(Math.pow(Math.max(0, c[i]), 2.4) * P.exp * P.wb[i], 1 / 2.4)
  // колёса: offset, gain, lift, gamma
  for (let i = 0; i < 3; i++) {
    let v = c[i] + P.off[i]
    v = v * P.gain[i] + P.lift[i] * (1 - v)
    c[i] = Math.pow(Math.max(0, v), 1 / P.gamma[i])
  }
  // контраст вокруг опорной точки
  const con = p('contrast')
  if (con !== 1) {
    const pv = p('pivot')
    for (let i = 0; i < 3; i++) c[i] = (c[i] - pv) * con + pv
  }
  // тени и света: подъём/опускание по яркости с мягкими границами
  const sh = p('sh')
  const hl = p('hl')
  if (sh || hl) {
    const Y = Math.min(1, Math.max(0, luma(c)))
    const d = sh * 0.3 * (1 - smooth(0, 0.55, Y)) + hl * 0.3 * smooth(0.45, 1, Y)
    for (let i = 0; i < 3; i++) c[i] += d
  }
  // насыщенность: общая × по яркости (тени/света) × вибрация (сильнее для бледных цветов)
  const Y = luma(c)
  const yc = Math.min(1, Math.max(0, Y))
  const sl = yc < 0.5 ? p('shSat') + (1 - p('shSat')) * smooth(0, 0.5, yc) : 1 + (p('hlSat') - 1) * smooth(0.5, 1, yc)
  const chroma = Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2])
  const s = p('sat') * sl * (1 + p('vib') * (1 - Math.min(1, chroma * 2)))
  if (s !== 1) for (let i = 0; i < 3; i++) c[i] = Y + (c[i] - Y) * s
  // кривые: канала, затем общая
  if (P.curves) for (let i = 0; i < 3; i++) c[i] = tab(P.curves[3], tab(P.curves[i], c[i]))
  // матовость: чёрный становится тёмно-серым, как у выцветшей плёнки
  const mt = p('matte')
  if (mt) for (let i = 0; i < 3; i++) c[i] = mt + c[i] * (1 - mt)
  for (let i = 0; i < 3; i++) c[i] = Math.min(1, Math.max(0, c[i]))
}

/** Ключ грейда: одинаковые настройки — одна и та же таблица. */
export function gradeKey(f: Pick<Fx, 'params' | 'amount'>) {
  const p = f.params ?? {}
  const parts = Object.keys(p)
    .sort()
    .map((k) => `${k}=${typeof p[k] === 'number' ? (p[k] as number).toFixed(4) : p[k]}`)
  return `${parts.join('&')}|${f.amount.toFixed(3)}`
}

function hash(s: string) {
  let h1 = 0x811c9dc5
  let h2 = 0
  for (let i = 0; i < s.length; i++) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619)
    h2 = (h2 * 31 + s.charCodeAt(i)) | 0
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

const cache = new Map<string, Lut3D>()
/** Таблица 33³ грейда (с учётом силы эффекта). Кэшируется по настройкам. */
export function gradeLut(f: Pick<Fx, 'params' | 'amount'>): Lut3D {
  const key = gradeKey(f)
  let l = cache.get(key)
  if (l) return l
  const n = GRADE_N
  const P = prepare(f.params)
  const mix = Math.max(0, Math.min(1, f.amount))
  const data = new Float32Array(n * n * n * 3)
  const c = [0, 0, 0]
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        const r0 = r / (n - 1)
        const g0 = g / (n - 1)
        const b0 = b / (n - 1)
        c[0] = r0
        c[1] = g0
        c[2] = b0
        gradeColor(c, P)
        const i = (r + g * n + b * n * n) * 3
        data[i] = r0 + (c[0] - r0) * mix
        data[i + 1] = g0 + (c[1] - g0) * mix
        data[i + 2] = b0 + (c[2] - b0) * mix
      }
  l = { n, data, min: [0, 0, 0], max: [1, 1, 1] }
  if (cache.size > 200) cache.clear()
  cache.set(key, l)
  return l
}

/** Виртуальный путь таблицы грейда для превью (LUT регистрируется в общем кэше без файла). */
export function gradeVirtualPath(f: Pick<Fx, 'params' | 'amount'>) {
  const path = `grade:${hash(gradeKey(f))}`
  registerLut(path, gradeLut(f))
  return path
}

/** Текст .cube для нативного рендера. */
export function gradeCubeText(l: Lut3D) {
  const lines = [`TITLE "JurasCodec grade"`, `LUT_3D_SIZE ${l.n}`]
  for (let i = 0; i < l.data.length; i += 3) lines.push(`${l.data[i].toFixed(6)} ${l.data[i + 1].toFixed(6)} ${l.data[i + 2].toFixed(6)}`)
  return lines.join('\n') + '\n'
}

// файлы таблиц для рендера: виртуальный путь → путь на диске
const files = new Map<string, string>()
/** Путь файла .cube грейда (для кодировщика); null — ещё не записан (prepareGradeFiles перед рендером). */
export const gradeFilePath = (virtual: string) => files.get(virtual) ?? null

/** Записать таблицы всех грейдов проекта в файлы .cube (кэш программы) перед рендером. */
export async function prepareGradeFiles(events: { fx: Fx[] }[]) {
  const { invoke } = await import('@tauri-apps/api/core')
  for (const e of events)
    for (const f of e.fx) {
      if (f.type !== 'grade') continue
      // ключевые кадры: таблица своя на каждое значение — пишется при первой встрече в nativeOps
      const v = gradeVirtualPath(f)
      if (files.has(v)) continue
      const path = await invoke<string>('grade_cube', { name: `${v.slice(6)}.cube`, text: gradeCubeText(gradeLut(f)) })
      files.set(v, path)
    }
}

/** Записать таблицу одного грейда (для анимированных значений во время рендера). */
export async function ensureGradeFile(f: Pick<Fx, 'params' | 'amount'>) {
  const v = gradeVirtualPath(f)
  if (files.has(v)) return files.get(v)!
  const { invoke } = await import('@tauri-apps/api/core')
  const path = await invoke<string>('grade_cube', { name: `${v.slice(6)}.cube`, text: gradeCubeText(gradeLut(f)) })
  files.set(v, path)
  return path
}

// ---------------------------------------------------------------- пресеты

const W = (deg: number, r: number) => ({ x: +(r * Math.cos((deg * Math.PI) / 180)).toFixed(3), y: +(r * Math.sin((deg * Math.PI) / 180)).toFixed(3) })
const wheel = (k: 'lift' | 'gamma' | 'gain' | 'off', deg: number, r: number, l = 0) => {
  const w = W(deg, r)
  return { [`${k}X`]: w.x, [`${k}Y`]: w.y, [`${k}L`]: l } as GradeParams
}
// оттенки на колесе: 0° красный, 30° оранжевый, 60° жёлтый, 120° зелёный, 180° голубой, 200° бирюзовый, 240° синий, 300° пурпурный
const S_CURVE = JSON.stringify({ m: [[0, 0], [0.25, 0.21], [0.75, 0.8], [1, 1]] })
const SOFT_S = JSON.stringify({ m: [[0, 0.02], [0.25, 0.23], [0.75, 0.78], [1, 0.97]] })

export interface GradePreset {
  id: string
  label: string
  group: 'Техника' | 'Кино' | 'Настроение' | 'Ч/Б' | 'Соцсети'
  hint: string
  p: GradeParams
}

export const GRADE_PRESETS: GradePreset[] = [
  // техническая основа: сначала привести исходник к Rec.709, потом творческий вид
  { id: 'base', label: 'Нейтральная основа', group: 'Техника', hint: 'Мягкий контраст и живость без смены цвета', p: { contrast: 1.06, vib: 0.12, sat: 1.02 } },
  { id: 'applelog', label: 'Apple Log → Rec.709', group: 'Техника', hint: 'Для съёмки iPhone в Apple Log', p: { input: 'applelog', contrast: 1.04, sat: 1.05 } },
  { id: 'slog3', label: 'S-Log3 → Rec.709', group: 'Техника', hint: 'Sony S-Log3 / S-Gamut3.Cine', p: { input: 'slog3', contrast: 1.04, sat: 1.05 } },
  { id: 'vlog', label: 'V-Log → Rec.709', group: 'Техника', hint: 'Panasonic V-Log / V-Gamut', p: { input: 'vlog', contrast: 1.04, sat: 1.05 } },
  { id: 'logc3', label: 'LogC3 → Rec.709', group: 'Техника', hint: 'ARRI LogC3 / AWG3, EI 800', p: { input: 'logc3', contrast: 1.04, sat: 1.05 } },
  { id: 'fixflat', label: 'Плоская картинка', group: 'Техника', hint: 'Вернуть контраст и цвет тусклой съёмке', p: { contrast: 1.18, sat: 1.15, vib: 0.15, sh: -0.08, hl: 0.06, pts: S_CURVE } },
  // кино
  { id: 'teal', label: 'Teal & Orange', group: 'Кино', hint: 'Блокбастер: бирюзовые тени, тёплая кожа', p: { ...wheel('lift', 200, 0.45), ...wheel('gain', 32, 0.3), contrast: 1.1, sat: 1.05, vib: 0.15, hlSat: 0.9 } },
  { id: 'kodak', label: 'Плёнка тёплая', group: 'Кино', hint: 'Тёплая печать, мягкие чёрные, сдержанные света', p: { ...wheel('lift', 170, 0.2), ...wheel('gain', 40, 0.25), temp: 0.12, matte: 0.035, hlSat: 0.85, sat: 0.97, pts: SOFT_S, contrast: 1.04 } },
  { id: 'fuji', label: 'Плёнка холодная', group: 'Кино', hint: 'Зеленовато-голубые тени, чистые света', p: { ...wheel('lift', 160, 0.3), ...wheel('gamma', 140, 0.08), temp: -0.06, sat: 0.94, contrast: 1.06, matte: 0.025 } },
  { id: 'bleach', label: 'Bleach bypass', group: 'Кино', hint: 'Жёсткий контраст, выбеленные цвета', p: { sat: 0.45, contrast: 1.32, hl: -0.08, sh: -0.04, pts: S_CURVE } },
  { id: 'thriller', label: 'Холодный триллер', group: 'Кино', hint: 'Сине-зелёный, плотные тени', p: { temp: -0.32, tint: 0.12, ...wheel('lift', 195, 0.35), sat: 0.78, contrast: 1.18, sh: -0.05 } },
  { id: 'night', label: 'День в ночь', group: 'Кино', hint: 'Дневная съёмка как лунная ночь', p: { exposure: -1.1, temp: -0.55, sat: 0.55, contrast: 1.12, ...wheel('lift', 225, 0.4), hl: -0.12 } },
  // настроение
  { id: 'golden', label: 'Золотой час', group: 'Настроение', hint: 'Тёплый закатный свет', p: { temp: 0.42, tint: -0.04, ...wheel('gain', 45, 0.25), hl: 0.04, sat: 1.08, vib: 0.1 } },
  { id: 'moody', label: 'Приглушённый (moody)', group: 'Настроение', hint: 'Тёмный, сдержанный, атмосферный', p: { exposure: -0.18, sat: 0.72, contrast: 1.14, ...wheel('lift', 200, 0.2), matte: 0.03, hl: -0.15 } },
  { id: 'vintage', label: 'Винтаж 70-х', group: 'Настроение', hint: 'Выцветшая плёнка, жёлтые света', p: { matte: 0.07, ...wheel('gain', 55, 0.3), ...wheel('lift', 320, 0.15), sat: 0.8, hlSat: 0.7, contrast: 0.95 } },
  { id: 'pastel', label: 'Пастель', group: 'Настроение', hint: 'Светлая, мягкая, матовая', p: { matte: 0.09, contrast: 0.86, sat: 0.85, vib: 0.2, hl: -0.08, exposure: 0.12 } },
  { id: 'cyber', label: 'Киберпанк', group: 'Настроение', hint: 'Синие тени, розово-пурпурные света', p: { ...wheel('lift', 245, 0.45), ...wheel('gain', 320, 0.35), temp: -0.15, sat: 1.25, contrast: 1.15 } },
  { id: 'matrix', label: 'Зелёный код', group: 'Настроение', hint: 'Зелёный оттенок цифрового мира', p: { ...wheel('gamma', 120, 0.25), ...wheel('lift', 150, 0.2), sat: 0.8, contrast: 1.12 } },
  // ч/б
  { id: 'bwhard', label: 'Ч/Б контрастный', group: 'Ч/Б', hint: 'Глубокий чёрный, яркие света', p: { sat: 0, contrast: 1.3, pts: S_CURVE } },
  { id: 'bwsoft', label: 'Ч/Б мягкий', group: 'Ч/Б', hint: 'Нежные полутона, матовый чёрный', p: { sat: 0, contrast: 0.95, matte: 0.04 } },
  { id: 'sepia', label: 'Сепия', group: 'Ч/Б', hint: 'Старое фото', p: { sat: 0.12, ...wheel('gamma', 35, 0.3), ...wheel('gain', 45, 0.2), matte: 0.05 } },
  // соцсети
  { id: 'shorts', label: 'Яркий для Shorts', group: 'Соцсети', hint: 'Сочно и чётко на экране телефона', p: { vib: 0.35, sat: 1.1, contrast: 1.1, sh: 0.1, hl: -0.06 } },
  { id: 'skin', label: 'Красивая кожа', group: 'Соцсети', hint: 'Портрет: тёплый тон, мягкие тени', p: { temp: 0.1, vib: 0.18, sat: 0.95, sh: 0.06, hl: -0.05, ...wheel('gamma', 30, 0.06) } },
  { id: 'clean', label: 'Чистый белый', group: 'Соцсети', hint: 'Светлый «журнальный» стиль', p: { exposure: 0.2, temp: -0.08, sat: 0.92, hl: -0.06, sh: 0.08, contrast: 1.02 } },
]

/** Применить грейд к ImageData на процессоре (превью без видеокарты, рендер в окне). */
export function applyGradeData(d: Uint8ClampedArray, f: Pick<Fx, 'params' | 'amount'>, sample: (l: Lut3D, r: number, g: number, b: number, o: number[]) => void) {
  const l = gradeLut(f)
  const o = [0, 0, 0]
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    sample(l, d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, o)
    d[i] = o[0] * 255
    d[i + 1] = o[1] * 255
    d[i + 2] = o[2] * 255
  }
}
