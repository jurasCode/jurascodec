// Видеоэффекты без CanvasRenderingContext2D.filter (его нет в WebKit / настольной версии).
// Цветовые эффекты сводятся в одну матрицу 3×4 по формулам спецификации CSS Filter Effects,
// размытие — трёхпроходный box blur (≈ гауссово).

import type { Fx } from '@/store/types'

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
    const fm = matrixFor(f)
    if (fm) {
      m = mul(fm, m)
      pending = true
    }
  }
  flush()
  ctx.putImageData(img, 0, 0)
}
