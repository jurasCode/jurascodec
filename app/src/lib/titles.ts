import type { Generator, TitleStyle } from '@/store/types'

/** Значения титра по умолчанию: белый текст по центру, тень, без обводки. */
export const TITLE_DEFAULTS: Required<Omit<TitleStyle, 'hlScale' | 'weight' | 'glow' | 'boxRadius' | 'lineHeight'>> = {
  font: 'system',
  size: 0.11,
  x: 0.5,
  y: 0.5,
  align: 'center',
  bold: true,
  italic: false,
  outline: 0,
  outlineColor: '#000000',
  shadow: true,
  box: false,
  boxColor: 'rgba(0,0,0,0.55)',
  anim: 'none',
  animDur: 0.6,
  animOut: false,
  words: [],
  hlColor: '#ffe11a',
  hlBox: false,
}

export const TITLE_ANIMS: { id: NonNullable<TitleStyle['anim']>; label: string }[] = [
  { id: 'none', label: 'Без анимации' },
  { id: 'fade', label: 'Проявление' },
  { id: 'slide', label: 'Выезд снизу' },
  { id: 'zoom', label: 'Увеличение' },
  { id: 'type', label: 'Печатная машинка' },
  { id: 'pop', label: 'Выпрыгивание' },
]

/** Прогресс анимации титра 0..1 в момент local события длиной len (1 — титр полностью виден). */
export function titleAnimProgress(st: TitleStyle, local: number, len: number) {
  if (!st.anim || st.anim === 'none') return 1
  const d = Math.max(0.05, st.animDur ?? 0.6)
  const pin = Math.min(1, Math.max(0, local / d))
  const pout = st.animOut ? Math.min(1, Math.max(0, (len - local) / d)) : 1
  return Math.min(pin, pout)
}

/** Шаблоны титров: готовые стиль, положение и анимация. */
export const TITLE_TEMPLATES: { label: string; gen: import('@/store/types').Generator }[] = [
  {
    label: 'Нижняя треть',
    gen: { type: 'text', color: '#ffffff', color2: '#000000', text: 'Имя Фамилия\nДолжность', size: 0.055, x: 0.07, y: 0.82, align: 'left', bold: true, box: true, boxColor: 'rgba(0,0,0,0.6)', shadow: false, anim: 'slide', animDur: 0.5, animOut: true },
  },
  {
    label: 'Заставка',
    gen: { type: 'text', color: '#ffffff', color2: '#000000', text: 'НАЗВАНИЕ', size: 0.14, x: 0.5, y: 0.5, align: 'center', bold: true, font: 'Futura', shadow: true, anim: 'zoom', animDur: 1, animOut: true },
  },
  {
    label: 'Концовка',
    gen: { type: 'text', color: '#ffffff', color2: '#000000', text: 'Спасибо за просмотр', size: 0.08, x: 0.5, y: 0.5, align: 'center', bold: false, font: 'Avenir Next', shadow: true, anim: 'fade', animDur: 1.2, animOut: true },
  },
  {
    label: 'Подпись',
    gen: { type: 'text', color: '#ffffff', color2: '#000000', text: 'Место, дата', size: 0.045, x: 0.5, y: 0.9, align: 'center', bold: false, outline: 0.06, outlineColor: '#000000', shadow: false, anim: 'type', animDur: 1.2, animOut: false },
  },
]

/** Шрифты macOS для титров. */
export const TITLE_FONTS: { id: string; label: string }[] = [
  { id: 'system', label: 'Системный (SF Pro)' },
  { id: 'Helvetica Neue', label: 'Helvetica Neue' },
  { id: 'Avenir Next', label: 'Avenir Next' },
  { id: 'Futura', label: 'Futura' },
  { id: 'Gill Sans', label: 'Gill Sans' },
  { id: 'Arial Black', label: 'Arial Black' },
  { id: 'Impact', label: 'Impact' },
  { id: 'Georgia', label: 'Georgia' },
  { id: 'Times New Roman', label: 'Times New Roman' },
  { id: 'Baskerville', label: 'Baskerville' },
  { id: 'Didot', label: 'Didot' },
  { id: 'Menlo', label: 'Menlo (моноширинный)' },
  { id: 'Courier New', label: 'Courier New' },
  { id: 'Marker Felt', label: 'Marker Felt' },
  { id: 'Snell Roundhand', label: 'Snell Roundhand' },
]

export const fontStack = (font: string) =>
  font === 'system' ? 'system-ui, -apple-system, sans-serif' : `"${font}", system-ui, sans-serif`

/** Караоке: индекс текущего слова (−1 — ещё ни одно) и «подскок» 0..1 в первые 0,12 с слова. */
export function karaokeAt(st: TitleStyle, local: number) {
  const w = st.words
  if (!w?.length) return { i: -1, pop: 0 }
  let i = -1
  while (i + 1 < w.length && w[i + 1] <= local + 1e-6) i++
  const since = i >= 0 ? local - w[i] : Infinity
  return { i, pop: since < 0.12 ? 1 - since / 0.12 : 0 }
}

const easeOutBack = (p: number) => 1 + 2.2 * Math.pow(p - 1, 3) + 1.2 * Math.pow(p - 1, 2)

/** Нарисовать титр (генератор «Текст»): общий код превью, рендера и Студии Shorts. */
export function drawTitle(ctx: CanvasRenderingContext2D, g: Generator, W: number, H: number, local: number, len = Infinity) {
  const st = { ...TITLE_DEFAULTS, ...g }
  const size = Math.max(4, Math.round(H * st.size))
  const x = W * st.x
  const yc = H * st.y
  // анимация появления/исчезновения
  const ap = titleAnimProgress(st, local, len)
  const ease = 1 - Math.pow(1 - ap, 3)
  ctx.save()
  if (st.anim === 'fade' || st.anim === 'slide' || st.anim === 'zoom') ctx.globalAlpha *= ease
  if (st.anim === 'pop') ctx.globalAlpha *= Math.min(1, ap * 3)
  if (st.anim === 'slide') ctx.translate(0, (1 - ease) * size * 1.2)
  if (st.anim === 'zoom' || st.anim === 'pop') {
    const z = st.anim === 'pop' ? 0.55 + 0.45 * easeOutBack(ap) : 0.8 + 0.2 * ease
    ctx.translate(x, yc)
    ctx.scale(z, z)
    ctx.translate(-x, -yc)
  }
  const weight = g.weight ?? (st.bold ? 700 : 500)
  ctx.font = `${st.italic ? 'italic ' : ''}${weight} ${size}px ${fontStack(st.font)}`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2
  const lines = g.text.split('\n')
  const lh = size * (g.lineHeight ?? 1.2)
  const y0 = yc - ((lines.length - 1) * lh) / 2
  const k = st.words.length ? karaokeAt(st, local) : { i: -1, pop: 0 }
  const hlScale = g.hlScale ?? 1
  // раскладка: строки → слова (у плашки слова — запас между словами, чтобы плашка не наезжала на соседей)
  const space = ctx.measureText(' ').width + (st.hlBox ? size * 0.3 : 0)
  let wi = 0
  const rows = lines.map((line, li) => {
    const ws = st.words.length ? line.split(' ').filter(Boolean) : [line]
    const widths = ws.map((w) => ctx.measureText(w).width)
    const total = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, ws.length - 1)
    let cx = st.align === 'left' ? x : st.align === 'right' ? x - total : x - total / 2
    const y = y0 + li * lh
    const items = ws.map((w, j) => {
      const it = { w, x: cx, wd: widths[j], i: wi++ }
      cx += widths[j] + space
      return it
    })
    return { y, total, left: items[0]?.x ?? x, items }
  })
  if (st.box) {
    ctx.fillStyle = st.boxColor
    const pad = size * 0.35
    if (g.boxRadius !== undefined) {
      // подложка по каждой строке, со скруглением
      for (const r of rows) {
        ctx.beginPath()
        ctx.roundRect(r.left - pad, r.y - lh / 2 - pad * 0.15, r.total + pad * 2, lh + pad * 0.3, size * g.boxRadius)
        ctx.fill()
      }
    } else {
      // подложка по самой широкой строке
      const wMax = Math.max(...rows.map((r) => r.total))
      const left = st.align === 'left' ? x : st.align === 'right' ? x - wMax : x - wMax / 2
      ctx.fillRect(left - pad, y0 - lh / 2 - pad / 2, wMax + pad * 2, lh * lines.length + pad)
    }
  }
  // печатная машинка: видна часть символов
  let budget = st.anim === 'type' ? Math.floor(lines.join('').length * ap) : Infinity
  const shadow = (on: boolean) => {
    if (!on) {
      ctx.shadowColor = 'transparent'
      return
    }
    if (g.glow) {
      ctx.shadowColor = g.glow
      ctx.shadowBlur = size * 0.45
      ctx.shadowOffsetY = 0
    } else if (st.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)'
      ctx.shadowBlur = size / 8
      ctx.shadowOffsetY = size / 14
    }
  }
  for (const r of rows) {
    for (const it of r.items) {
      const text = it.w.slice(0, Math.max(0, budget))
      budget -= it.w.length
      if (!text) continue
      const cur = it.i === k.i
      ctx.save()
      const z = cur ? hlScale + 0.14 * k.pop : 1
      if (z !== 1) {
        ctx.translate(it.x + it.wd / 2, r.y)
        ctx.scale(z, z)
        ctx.translate(-(it.x + it.wd / 2), -r.y)
      }
      if (cur && st.hlBox) {
        const px = size * 0.2
        ctx.fillStyle = st.hlColor
        ctx.beginPath()
        ctx.roundRect(it.x - px, r.y - size * 0.6, it.wd + px * 2, size * 1.2, size * 0.24)
        ctx.fill()
      } else if (st.outline > 0) {
        // обводка снизу с тенью, заливка сверху — чисто, без двойной тени
        shadow(true)
        ctx.strokeStyle = st.outlineColor
        ctx.lineWidth = size * st.outline * 2
        ctx.strokeText(text, it.x, r.y)
      }
      shadow(st.outline <= 0 && !(cur && st.hlBox))
      if (g.glow) {
        shadow(true)
        ctx.fillStyle = cur && !st.hlBox && st.words.length ? st.hlColor : g.color
        ctx.fillText(text, it.x, r.y)
        shadow(false)
      }
      ctx.fillStyle = cur && !st.hlBox && st.words.length ? st.hlColor : g.color
      ctx.fillText(text, it.x, r.y)
      ctx.restore()
    }
  }
  ctx.restore()
}
