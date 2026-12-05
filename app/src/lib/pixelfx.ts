// Видеоэффекты без CanvasRenderingContext2D.filter (его нет в WebKit / настольной версии).
// Цветовые эффекты сводятся в одну матрицу 3×4 по формулам спецификации CSS Filter Effects,
// размытие — трёхпроходный box blur (≈ гауссово).

import type { Fx } from '@/store/types'
import { fxParam } from '@/lib/dnd'
import { curvesTables, lutFor, lutSample, parseCurves, wheelsTables, type Lut3D } from '@/lib/curves'
import { applyGradeData, gradeVirtualPath } from '@/lib/grade'

type M = number[] // 12 элементов: 3 строки × (r, g, b, смещение)

const ID: M = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]

function mul(a: M, b: M): M {
  // результат = a ∘ b (сначала b, потом a)
  const o = new Array(12).fill(0)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 4 + c] = a[r * 4] * b[c] + a[r * 4 + 1] * b[4 + c] + a[r * 4 + 2] * b[8 + c]
    o[r * 4 + 3] = a[r * 4] * b[3] + a[r * 4 + 1] * b[7] + a[r * 4 + 2] * b[11] + a[r * 4 + 3]
  }
  return o
}

function matrixFor(f: Fx): M | null {
  const a = f.amount
  switch (f.type) {
    case 'brightness':
      return [a, 0, 0, 0, 0, a, 0, 0, 0, 0, a, 0]
    case 'contrast': {
      const o = 0.5 - 0.5 * a
      return [a, 0, 0, o, 0, a, 0, o, 0, 0, a, o]
    }
    case 'invert': {
      const k = 1 - 2 * a
      return [k, 0, 0, a, 0, k, 0, a, 0, 0, k, a]
    }
    case 'saturate':
    case 'grayscale': {
      const s = f.type === 'saturate' ? a : 1 - Math.min(1, a)
      return [
        0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0,
        0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0,
        0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s, 0,
      ]
    }
    case 'sepia': {
      const k = 1 - Math.min(1, a)
      return [
        0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k, 0,
        0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k, 0,
        0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k, 0,
      ]
    }
    case 'hue': {
      const r = (a * Math.PI) / 180
      const c = Math.cos(r)
      const s = Math.sin(r)
      return [
        0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0,
        0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0,
        0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0,
      ]
    }
    default:
      return null
  }
}

function applyMatrix(d: Uint8ClampedArray, m: M) {
  const off = [m[3] * 255, m[7] * 255, m[11] * 255]
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    d[i] = m[0] * r + m[1] * g + m[2] * b + off[0]
    d[i + 1] = m[4] * r + m[5] * g + m[6] * b + off[1]
    d[i + 2] = m[8] * r + m[9] * g + m[10] * b + off[2]
  }
}

function boxPass(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number, horizontal: boolean) {
  const len = horizontal ? w : h
  const lines = horizontal ? h : w
  const step = horizontal ? 4 : w * 4
  const div = 2 * r + 1
  for (let l = 0; l < lines; l++) {
    const base = horizontal ? l * w * 4 : l * 4
    for (let c = 0; c < 4; c++) {
      let acc = 0
      for (let k = -r; k <= r; k++) acc += src[base + Math.min(len - 1, Math.max(0, k)) * step + c]
      for (let x = 0; x < len; x++) {
        dst[base + x * step + c] = acc / div
        const add = Math.min(len - 1, x + r + 1)
        const sub = Math.max(0, x - r)
        acc += src[base + add * step + c] - src[base + sub * step + c]
      }
    }
  }
}

function blur(img: ImageData, sigma: number) {
  if (sigma < 0.5) return
  // три box-прохода дают приближение гауссова размытия с этим sigma
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2))
  const { width: w, height: h, data } = img
  const tmp = new Uint8ClampedArray(data.length)
  for (let i = 0; i < 3; i++) {
    boxPass(data, tmp, w, h, r, true)
    boxPass(tmp, data, w, h, r, false)
  }
}

/**
 * Цветокоррекция: таблица на канал (экспозиция, баланс белого, lift/gamma/gain, контраст вокруг середины),
 * затем насыщенность. amount — смешивание с исходником.
 */
function colorGrade(d: Uint8ClampedArray, f: Fx) {
  const n = (k: string) => Number(fxParam(f, k))
  const exp = Math.pow(2, n('exposure'))
  const temp = n('temperature')
  const tint = n('tint')
  const wb = [1 + 0.25 * temp - 0.05 * tint, 1 + 0.12 * tint, 1 - 0.25 * temp - 0.05 * tint]
  const lift = n('lift')
  const gamma = n('gamma')
  const gain = n('gain')
  const con = n('contrast')
  const sat = n('saturation')
  const mix = Math.max(0, Math.min(1, f.amount))
  const lut = [0, 1, 2].map((c) => {
    const t = new Uint8ClampedArray(256)
    for (let i = 0; i < 256; i++) {
      let v = (i / 255) * exp * wb[c]
      v = v * gain + lift * (1 - v) // lift поднимает тени, gain — света
      v = Math.pow(Math.max(0, v), 1 / gamma)
      v = (v - 0.5) * con + 0.5
      t[i] = Math.round((i / 255) * (1 - mix) * 255 + v * mix * 255)
    }
    return t
  })
  const s = 1 + (sat - 1) * mix
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    const r = lut[0][d[i]]
    const g = lut[1][d[i + 1]]
    const b = lut[2][d[i + 2]]
    if (s === 1) {
      d[i] = r
      d[i + 1] = g
      d[i + 2] = b
    } else {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b
      d[i] = y + (r - y) * s
      d[i + 1] = y + (g - y) * s
      d[i + 2] = y + (b - y) * s
    }
  }
}

const hex = (h: string) => {
  const v = parseInt(h.replace('#', '').padEnd(6, '0').slice(0, 6), 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}

/**
 * Хромакей: расстояние до цвета фона в плоскости цветности (Cb/Cr, BT.709) → прозрачность.
 * Мягкость — плавный переход края, подавление ореола убирает отсвет фона с краёв объекта.
 */
function chromaKey(d: Uint8ClampedArray, f: Fx) {
  const [kr, kg, kb] = hex(String(fxParam(f, 'key')))
  const cb = (r: number, g: number, b: number) => -0.1146 * r - 0.3854 * g + 0.5 * b
  const cr = (r: number, g: number, b: number) => 0.5 * r - 0.4542 * g - 0.0458 * b
  const kcb = cb(kr, kg, kb)
  const kcr = cr(kr, kg, kb)
  const tol = Number(fxParam(f, 'tolerance')) * 180
  const soft = Math.max(1, Number(fxParam(f, 'softness')) * 180)
  const spill = Number(fxParam(f, 'spill'))
  const mix = Math.max(0, Math.min(1, f.amount))
  // канал, который доминирует в цвете фона (для подавления ореола)
  const dom = kg >= kr && kg >= kb ? 1 : kb >= kr ? 2 : 0
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    const r = d[i]
    const g = d[i + 1]
    const b = d[i + 2]
    const dist = Math.hypot(cb(r, g, b) - kcb, cr(r, g, b) - kcr)
    const a = dist <= tol ? 0 : dist >= tol + soft ? 1 : (dist - tol) / soft
    const alpha = 1 - mix * (1 - a)
    d[i + 3] = d[i + 3] * alpha
    if (spill > 0 && a < 1 + 1e-6) {
      const o = [r, g, b]
      const other = (o[(dom + 1) % 3] + o[(dom + 2) % 3]) / 2
      if (o[dom] > other) d[i + dom] = o[dom] - (o[dom] - other) * spill * mix
    }
  }
}

function applyTables(d: Uint8ClampedArray, t: Uint8Array[]) {
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    d[i] = t[0][d[i]]
    d[i + 1] = t[1][d[i + 1]]
    d[i + 2] = t[2][d[i + 2]]
  }
}

/** Превью в окне: LUT берётся из заранее сведённой таблицы 64³ одним обращением (рендер считает точно). */
let previewMode = false
/** «До»: грейд временно не применяется (сравнение в окне цветокоррекции). */
let gradeBypass = false
export const setGradeBypass = (v: boolean) => (gradeBypass = v)
export const setPreviewMode = (v: boolean) => (previewMode = v)
const baked = new WeakMap<Lut3D, Uint8Array>()
function bakedLut(l: Lut3D) {
  let t = baked.get(l)
  if (!t) {
    t = new Uint8Array(64 * 64 * 64 * 3)
    const o = [0, 0, 0]
    for (let b = 0; b < 64; b++)
      for (let g = 0; g < 64; g++)
        for (let r = 0; r < 64; r++) {
          lutSample(l, (r * 4 + 2) / 255, (g * 4 + 2) / 255, (b * 4 + 2) / 255, o)
          const i = (r + g * 64 + b * 4096) * 3
          t[i] = Math.round(Math.min(1, Math.max(0, o[0])) * 255)
          t[i + 1] = Math.round(Math.min(1, Math.max(0, o[1])) * 255)
          t[i + 2] = Math.round(Math.min(1, Math.max(0, o[2])) * 255)
        }
    baked.set(l, t)
  }
  return t
}

/** 3D LUT: трилинейная интерполяция, смешивание с исходником по силе эффекта. */
function applyLut(d: Uint8ClampedArray, f: Fx) {
  const l = lutFor(String(fxParam(f, 'file')))
  if (!l) return
  const mix = Math.max(0, Math.min(1, f.amount))
  if (previewMode) {
    const t = bakedLut(l)
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] === 0) continue
      const k = ((d[i] >> 2) + (d[i + 1] >> 2) * 64 + (d[i + 2] >> 2) * 4096) * 3
      d[i] = d[i] * (1 - mix) + t[k] * mix
      d[i + 1] = d[i + 1] * (1 - mix) + t[k + 1] * mix
      d[i + 2] = d[i + 2] * (1 - mix) + t[k + 2] * mix
    }
    return
  }
  const o = [0, 0, 0]
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    lutSample(l, d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, o)
    d[i] = d[i] * (1 - mix) + o[0] * 255 * mix
    d[i + 1] = d[i + 1] * (1 - mix) + o[1] * 255 * mix
    d[i + 2] = d[i + 2] * (1 - mix) + o[2] * 255 * mix
  }
}

let support: boolean | null = null
/** Поддерживает ли движок ctx.filter (Chrome — да, WebKit — нет). */
export function canvasFilterSupported() {
  if (support === null) {
    const c = document.createElement('canvas').getContext('2d')!
    support = 'filter' in c
  }
  return support
}

/** Применить цепочку эффектов к содержимому canvas на месте. scale — масштаб превью (для радиуса размытия). */
export function applyFxPixels(canvas: HTMLCanvasElement | OffscreenCanvas, fx: Fx[], scale: number) {
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
  let m: M = ID
  let pending = false
  const flush = () => {
    if (pending) applyMatrix(img.data, m)
    m = ID
    pending = false
  }
  for (const f of fx) {
    if (f.type === 'blur') {
      flush()
      blur(img, f.amount * scale)
      continue
    }
    if (f.type === 'grade') {
      flush()
      if (!gradeBypass) applyGradeData(img.data, f, lutSample)
      continue
    }
    if (f.type === 'color' || f.type === 'chromakey' || f.type === 'curves' || f.type === 'lut' || f.type === 'wheels') {
      flush()
      if (f.type === 'color') colorGrade(img.data, f)
      else if (f.type === 'chromakey') chromaKey(img.data, f)
      else if (f.type === 'wheels') applyTables(img.data, wheelsTables((k) => Number(f.params?.[k] ?? 0), Math.max(0, Math.min(1, f.amount))))
      else if (f.type === 'curves') applyTables(img.data, curvesTables(parseCurves(fxParam(f, 'pts')), Math.max(0, Math.min(1, f.amount))))
      else applyLut(img.data, f)
      continue
    }
    const fm = matrixFor(f)
    if (fm) {
      m = mul(fm, m)
      pending = true
    }
  }
  flush()
  ctx.putImageData(img, 0, 0)
}

/** Таблицы и насыщенность цветокоррекции (как в colorGrade) — для нативной обработки. */
function gradeTables(f: Fx): { lut: Uint8Array[]; sat: number } {
  const n = (k: string) => Number(fxParam(f, k))
  const exp = Math.pow(2, n('exposure'))
  const temp = n('temperature')
  const tint = n('tint')
  const wb = [1 + 0.25 * temp - 0.05 * tint, 1 + 0.12 * tint, 1 - 0.25 * temp - 0.05 * tint]
  const lift = n('lift')
  const gamma = n('gamma')
  const gain = n('gain')
  const con = n('contrast')
  const mix = Math.max(0, Math.min(1, f.amount))
  const lut = [0, 1, 2].map((c) => {
    const t = new Uint8Array(256)
    for (let i = 0; i < 256; i++) {
      let v = (i / 255) * exp * wb[c]
      v = v * gain + lift * (1 - v)
      v = Math.pow(Math.max(0, v), 1 / gamma)
      v = (v - 0.5) * con + 0.5
      t[i] = Math.max(0, Math.min(255, Math.round((i / 255) * (1 - mix) * 255 + v * mix * 255)))
    }
    return t
  })
  return { lut, sat: 1 + (n('saturation') - 1) * mix }
}

export type NativeOp = { k: 'matrix' | 'chroma'; m: number[] } | { k: 'lut3d'; path: string; m: number[] } | { k: 'lut'; r: number[]; g: number[]; b: number[] } | { k: 'blur'; radius: number }

/**
 * Цепочка эффектов → операции нативного кодировщика (умный рендер), та же математика, что applyFxPixels.
 * null — в цепочке есть эффект, который считается только здесь (хромакей).
 */
export function nativeOps(fx: Fx[], scale: number): NativeOp[] | null {
  const out: NativeOp[] = []
  let m: M = ID
  let pending = false
  const flush = () => {
    if (pending) out.push({ k: 'matrix', m: [...m] })
    m = ID
    pending = false
  }
  for (const f of fx) {
    if (f.type === 'chromakey') {
      flush()
      const k = String(fxParam(f, 'key')).replace('#', '').padEnd(6, '0')
      const v = parseInt(k.slice(0, 6), 16)
      out.push({ k: 'chroma', m: [(v >> 16) & 255, (v >> 8) & 255, v & 255, Number(fxParam(f, 'tolerance')), Number(fxParam(f, 'softness')), Number(fxParam(f, 'spill')), f.amount] })
      continue
    }
    if (f.type === 'wheels') {
      flush()
      const t = wheelsTables((k) => Number(f.params?.[k] ?? 0), Math.max(0, Math.min(1, f.amount)))
      out.push({ k: 'lut', r: [...t[0]], g: [...t[1]], b: [...t[2]] })
      continue
    }
    if (f.type === 'curves') {
      flush()
      const t = curvesTables(parseCurves(fxParam(f, 'pts')), Math.max(0, Math.min(1, f.amount)))
      out.push({ k: 'lut', r: [...t[0]], g: [...t[1]], b: [...t[2]] })
      continue
    }
    if (f.type === 'grade') {
      flush()
      if (!gradeBypass) out.push({ k: 'lut3d', path: gradeVirtualPath(f), m: [1] })
      continue
    }
    if (f.type === 'lut') {
      flush()
      const path = String(fxParam(f, 'file'))
      if (path) out.push({ k: 'lut3d', path, m: [Math.max(0, Math.min(1, f.amount))] })
      continue
    }
    if (f.type === 'blur') {
      flush()
      const sigma = f.amount * scale
      if (sigma >= 0.5) out.push({ k: 'blur', radius: Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2)) })
      continue
    }
    if (f.type === 'color') {
      flush()
      const g = gradeTables(f)
      out.push({ k: 'lut', r: [...g.lut[0]], g: [...g.lut[1]], b: [...g.lut[2]] })
      if (g.sat !== 1) {
        const s = g.sat
        // y + (c − y)·s с весами BT.709 — линейная матрица
        const w = [0.2126, 0.7152, 0.0722]
        out.push({ k: 'matrix', m: [0, 1, 2].flatMap((r) => [...[0, 1, 2].map((c) => w[c] * (1 - s) + (r === c ? s : 0)), 0]) })
      }
      continue
    }
    const fm = matrixFor(f)
    if (fm) {
      m = mul(fm, m)
      pending = true
    }
  }
  flush()
  return out
}
