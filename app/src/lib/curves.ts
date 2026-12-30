// Кривые и 3D LUT (.cube): общая математика для превью (окно) и рендера (таблицы уходят в кодировщик).

export type CurvePts = [number, number][]
export interface Curves {
  m: CurvePts // общая (яркость всех каналов)
  r: CurvePts
  g: CurvePts
  b: CurvePts
}
export const CURVE_IDENTITY: CurvePts = [
  [0, 0],
  [1, 1],
]
export const DEFAULT_CURVES: Curves = { m: CURVE_IDENTITY, r: CURVE_IDENTITY, g: CURVE_IDENTITY, b: CURVE_IDENTITY }

export function parseCurves(v: unknown): Curves {
  try {
    const c = typeof v === 'string' ? (JSON.parse(v) as Partial<Curves>) : {}
    const ok = (p: unknown): CurvePts =>
      Array.isArray(p) && p.length >= 2 ? (p as CurvePts).map(([x, y]) => [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))] as [number, number]).sort((a, b) => a[0] - b[0]) : CURVE_IDENTITY
    return { m: ok(c.m), r: ok(c.r), g: ok(c.g), b: ok(c.b) }
  } catch {
    return DEFAULT_CURVES
  }
}

/** Монотонная кубическая интерполяция (Фрича — Карлсона): кривая без выбросов между точками. */
export function curveTable(pts: CurvePts): Float64Array {
  const n = pts.length
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const d = new Array(n - 1).fill(0).map((_, i) => (ys[i + 1] - ys[i]) / Math.max(1e-9, xs[i + 1] - xs[i]))
  const m = new Array(n).fill(0)
  m[0] = d[0]
  m[n - 1] = d[n - 2]
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = 0
      m[i + 1] = 0
      continue
    }
    const a = m[i] / d[i]
    const b = m[i + 1] / d[i]
    const h = a * a + b * b
    if (h > 9) {
      const t = 3 / Math.sqrt(h)
      m[i] = t * a * d[i]
      m[i + 1] = t * b * d[i]
    }
  }
  const out = new Float64Array(256)
  for (let k = 0; k < 256; k++) {
    const x = k / 255
    let i = 0
    while (i < n - 2 && x > xs[i + 1]) i++
    if (x <= xs[0]) out[k] = ys[0]
    else if (x >= xs[n - 1]) out[k] = ys[n - 1]
    else {
      const h = xs[i + 1] - xs[i]
      const t = (x - xs[i]) / h
      const t2 = t * t
      const t3 = t2 * t
      out[k] = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]
    }
    out[k] = Math.min(1, Math.max(0, out[k]))
  }
  return out
}

/** Итоговые таблицы на канал: сначала кривая канала, затем общая; mix — сила эффекта. */
export function curvesTables(c: Curves, mix: number): Uint8Array[] {
  const tm = curveTable(c.m)
  return [c.r, c.g, c.b].map((p) => {
    const tc = curveTable(p)
    const t = new Uint8Array(256)
    for (let i = 0; i < 256; i++) {
      const v = tm[Math.round(tc[i] * 255)] * 255
      t[i] = Math.round(i * (1 - mix) + v * mix)
    }
    return t
  })
}

// ---------------------------------------------------------------- 3D LUT (.cube)

export interface Lut3D {
  n: number
  data: Float32Array // r быстрее всего, затем g, затем b; по 3 значения
  min: [number, number, number]
  max: [number, number, number]
}

/** Разбор .cube (Adobe/Resolve): LUT_3D_SIZE, DOMAIN_MIN/MAX, строки «r g b». */
export function parseCube(text: string): Lut3D {
  let n = 0
  let min: [number, number, number] = [0, 0, 0]
  let max: [number, number, number] = [1, 1, 1]
  const vals: number[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const up = line.toUpperCase()
    if (up.startsWith('LUT_3D_SIZE')) n = parseInt(line.split(/\s+/)[1])
    else if (up.startsWith('DOMAIN_MIN')) min = line.split(/\s+/).slice(1, 4).map(Number) as [number, number, number]
    else if (up.startsWith('DOMAIN_MAX')) max = line.split(/\s+/).slice(1, 4).map(Number) as [number, number, number]
    else if (/^[-+\d.]/.test(line)) {
      const p = line.split(/\s+/).map(Number)
      if (p.length >= 3) vals.push(p[0], p[1], p[2])
    }
  }
  if (n < 2 || vals.length < n * n * n * 3) throw new Error('файл .cube повреждён или это не 3D LUT')
  return { n, data: new Float32Array(vals.slice(0, n * n * n * 3)), min, max }
}

/** Трилинейная интерполяция LUT для цвета 0..1. */
export function lutSample(l: Lut3D, r: number, g: number, b: number, out: number[]) {
  const n = l.n
  const f = (v: number, c: number) => Math.min(n - 1, Math.max(0, ((v - l.min[c]) / (l.max[c] - l.min[c])) * (n - 1)))
  const x = f(r, 0)
  const y = f(g, 1)
  const z = f(b, 2)
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const z0 = Math.floor(z)
  const x1 = Math.min(n - 1, x0 + 1)
  const y1 = Math.min(n - 1, y0 + 1)
  const z1 = Math.min(n - 1, z0 + 1)
  const dx = x - x0
  const dy = y - y0
  const dz = z - z0
  const at = (i: number, j: number, k: number, c: number) => l.data[(i + j * n + k * n * n) * 3 + c]
  for (let c = 0; c < 3; c++) {
    const c00 = at(x0, y0, z0, c) * (1 - dx) + at(x1, y0, z0, c) * dx
    const c10 = at(x0, y1, z0, c) * (1 - dx) + at(x1, y1, z0, c) * dx
    const c01 = at(x0, y0, z1, c) * (1 - dx) + at(x1, y0, z1, c) * dx
    const c11 = at(x0, y1, z1, c) * (1 - dx) + at(x1, y1, z1, c) * dx
    out[c] = (c00 * (1 - dy) + c10 * dy) * (1 - dz) + (c01 * (1 - dy) + c11 * dy) * dz
  }
}

const luts = new Map<string, Lut3D | 'loading' | 'error'>()
const lastCheck = new Map<string, number>()
let onLoaded: (() => void) | null = null
export const setLutLoadedHandler = (f: () => void) => (onLoaded = f)

/** Зарегистрировать готовую таблицу под виртуальным путём (грейд из окна цветокоррекции). */
export const registerLut = (path: string, l: Lut3D) => void luts.set(path, l)

/** LUT по пути файла: загружается в фоне при первом обращении; null — ещё не готов или не читается. */
export function lutFor(path: string): Lut3D | null {
  const v = luts.get(path)
  if (v && v !== 'loading' && v !== 'error') return v
  if (!v && !path.startsWith('grade:')) void ensureLut(path)
  return null
}

export async function ensureLut(path: string): Promise<Lut3D | null> {
  const v = luts.get(path)
  // ошибку не запоминаем навсегда: файл могли вернуть на место
  if (v && v !== 'loading' && v !== 'error') return v
  luts.set(path, 'loading')
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const l = parseCube(await invoke<string>('read_text', { path }))
    luts.set(path, l)
    onLoaded?.()
    return l
  } catch {
    luts.set(path, 'error')
    return null
  }
}

/** Состояние LUT для интерфейса: загружен, грузится, файл не читается. */
export function lutState(path: string): 'ok' | 'loading' | 'error' | 'none' {
  if (!path) return 'none'
  const v = luts.get(path)
  if (!v) {
    void ensureLut(path)
    return 'loading'
  }
  // не найденный файл перепроверяется не чаще раза в 3 с — если его вернули на место, отметка исчезнет
  if (v === 'error' && Date.now() - (lastCheck.get(path) ?? 0) > 3000) {
    lastCheck.set(path, Date.now())
    void ensureLut(path)
  }
  return v === 'loading' ? 'loading' : v === 'error' ? 'error' : 'ok'
}

/** Пути LUT в документе (включая вложенные таймлайны). */
type LutEvents = { events: { fx: { type: string; params?: Record<string, number | string>; keys?: { params?: Record<string, number | string> }[] }[] }[] }
export function lutPaths(doc: LutEvents & { nests?: Record<string, LutEvents> }) {
  const out = new Set<string>()
  const scan = (evs: typeof doc.events) => {
    for (const e of evs) for (const f of e.fx) {
      if (f.type !== 'lut') continue
      if (f.params?.file) out.add(String(f.params.file))
      for (const k of f.keys ?? []) if (k.params?.file) out.add(String(k.params.file))
    }
  }
  scan(doc.events)
  for (const n of Object.values(doc.nests ?? {})) scan(n.events)
  return [...out]
}

/** Файлы LUT проекта, которых нет на диске или которые не читаются. */
export async function missingLuts(doc: Parameters<typeof lutPaths>[0]): Promise<string[]> {
  const paths = lutPaths(doc)
  const bad: string[] = []
  for (const p of paths) if (!(await ensureLut(p))) bad.push(p)
  return bad
}

// ---------------------------------------------------------------- цветовые колёса

/** Оттенок колеса (x, y в круге радиуса 1) → сдвиг по каналам R, G, B с нулевой суммой (яркость не меняется). */
export function wheelTint(x: number, y: number): [number, number, number] {
  const r = Math.min(1, Math.hypot(x, y))
  if (r < 1e-4) return [0, 0, 0]
  const a = Math.atan2(y, x) // 0 — красный, против часовой: жёлтый, зелёный, голубой…
  return [r * Math.cos(a), r * Math.cos(a - (2 * Math.PI) / 3), r * Math.cos(a + (2 * Math.PI) / 3)]
}

/**
 * Таблицы на канал для колёс lift/gamma/gain: v' = (v·gain + lift·(1 − v))^(1/gamma).
 * p(name) — числовой параметр эффекта; mix — сила.
 */
export function wheelsTables(p: (k: string) => number, mix: number): Uint8Array[] {
  const lt = wheelTint(p('liftX'), p('liftY'))
  const gt = wheelTint(p('gammaX'), p('gammaY'))
  const nt = wheelTint(p('gainX'), p('gainY'))
  return [0, 1, 2].map((c) => {
    const lift = p('liftL') * 0.25 + lt[c] * 0.12
    const gamma = Math.max(0.1, 1 + p('gammaL') * 0.6 + gt[c] * 0.3)
    const gain = Math.max(0, 1 + p('gainL') * 0.6 + nt[c] * 0.3)
    const t = new Uint8Array(256)
    for (let i = 0; i < 256; i++) {
      const v0 = i / 255
      let v = v0 * gain + lift * (1 - v0)
      v = Math.pow(Math.max(0, v), 1 / gamma)
      t[i] = Math.round(Math.max(0, Math.min(1, v0 * (1 - mix) + v * mix)) * 255)
    }
    return t
  })
}

/**
 * Найти пропавшие LUT в выбранной папке (по имени файла, рекурсивно) и переподключить их во всём проекте,
 * включая вложенные таймлайны. Возвращает число найденных файлов.
 */
export async function relinkLutsFromFolder(): Promise<{ found: number; missing: number } | null> {
  const { useEditor, commit } = await import('@/store/editor')
  const doc = useEditor.getState().doc
  const bad = await missingLuts(doc)
  if (!bad.length) return { found: 0, missing: 0 }
  const { open } = await import('@tauri-apps/plugin-dialog')
  const dir = await open({ directory: true, title: 'Папка, где лежат файлы LUT' })
  if (typeof dir !== 'string') return null
  const { invoke } = await import('@tauri-apps/api/core')
  const names = [...new Set(bad.map((p) => p.split('/').pop()!))]
  const hits = await invoke<Record<string, string>>('find_files', { dir, names })
  const map = new Map<string, string>()
  for (const p of bad) {
    const hit = hits[p.split('/').pop()!]
    if (hit && (await ensureLut(hit))) map.set(p, hit)
  }
  if (map.size) {
    type Evs = typeof doc.events
    const fix = (evs: Evs): Evs =>
      evs.map((e) =>
        e.fx.some((f) => f.type === 'lut' && map.has(String(f.params?.file)))
          ? { ...e, fx: e.fx.map((f) => (f.type === 'lut' && map.has(String(f.params?.file)) ? { ...f, params: { ...f.params, file: map.get(String(f.params?.file))! } } : f)) }
          : e,
      )
    commit('Переподключение LUT', (d) => ({
      ...d,
      events: fix(d.events),
      nests: d.nests ? Object.fromEntries(Object.entries(d.nests).map(([k, n]) => [k, { ...n, events: fix(n.events) }])) : d.nests,
    }))
  }
  return { found: map.size, missing: bad.length - map.size }
}
