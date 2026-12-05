import type { Generator, TitleStyle } from '@/store/types'

/** Значения титра по умолчанию: белый текст по центру, тень, без обводки. */
export const TITLE_DEFAULTS: Required<TitleStyle> = {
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

/** Нарисовать титр (генератор «Текст»): общий код превью, рендера и Студии Shorts. */
export function drawTitle(ctx: CanvasRenderingContext2D, g: Generator, W: number, H: number, local: number, len = Infinity) {
  const st = { ...TITLE_DEFAULTS, ...g }
  const size = Math.max(4, Math.round(H * st.size))
  // анимация появления/исчезновения
  const ap = titleAnimProgress(st, local, len)
  const ease = 1 - Math.pow(1 - ap, 3)
  ctx.save()
  if (st.anim === 'fade' || st.anim === 'slide' || st.anim === 'zoom') ctx.globalAlpha *= ease
  if (st.anim === 'slide') ctx.translate(0, (1 - ease) * size * 1.2)
  if (st.anim === 'zoom') {
    const z = 0.8 + 0.2 * ease
    ctx.translate(W * st.x, H * st.y)
    ctx.scale(z, z)
    ctx.translate(-W * st.x, -H * st.y)
  }
  ctx.font = `${st.italic ? 'italic ' : ''}${st.bold ? 700 : 500} ${size}px ${fontStack(st.font)}`
  ctx.textAlign = st.align
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  const lines = g.text.split('\n')
  const lh = size * 1.2
  const x = W * st.x
  const y0 = H * st.y - ((lines.length - 1) * lh) / 2
  if (st.box) {
    // подложка по самой широкой строке
    const wMax = Math.max(...lines.map((l) => ctx.measureText(l).width))
    const pad = size * 0.35
    const left = st.align === 'left' ? x : st.align === 'right' ? x - wMax : x - wMax / 2
    ctx.fillStyle = st.boxColor
    ctx.fillRect(left - pad, y0 - lh / 2 - pad / 2, wMax + pad * 2, lh * lines.length + pad)
  }
  if (st.shadow) {
    ctx.shadowColor = 'rgba(0,0,0,0.65)'
    ctx.shadowBlur = size / 5
    ctx.shadowOffsetY = size / 18
  }
  const stroke = (t: string, x: number, y: number) => {
    if (st.outline > 0) {
      ctx.strokeStyle = st.outlineColor
      ctx.lineWidth = size * st.outline * 2
      ctx.strokeText(t, x, y)
    }
  }
  if (st.words.length) {
    // караоке: строка рисуется по словам, текущее слово — цветом или на плашке, с лёгким подскоком
    const k = karaokeAt(st, local)
    // у плашки слова — запас между словами, чтобы плашка не наезжала на соседей
    const space = ctx.measureText(' ').width + (st.hlBox ? size * 0.3 : 0)
    let wi = 0
    ctx.textAlign = 'left'
    lines.forEach((line, li) => {
      const ws = line.split(' ').filter(Boolean)
      const widths = ws.map((w) => ctx.measureText(w).width)
      const total = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, ws.length - 1)
      let cx = st.align === 'left' ? x : st.align === 'right' ? x - total : x - total / 2
      const y = y0 + li * lh
      ws.forEach((w, j) => {
        const cur = wi === k.i
        ctx.save()
        if (cur && k.pop > 0) {
          const z = 1 + 0.14 * k.pop
          ctx.translate(cx + widths[j] / 2, y)
          ctx.scale(z, z)
          ctx.translate(-(cx + widths[j] / 2), -y)
        }
        if (cur && st.hlBox) {
          const px = size * 0.18
          const r = size * 0.22
          ctx.save()
          ctx.shadowColor = 'transparent'
          ctx.fillStyle = st.hlColor
          ctx.beginPath()
          ctx.roundRect(cx - px, y - size * 0.62, widths[j] + px * 2, size * 1.22, r)
          ctx.fill()
          ctx.restore()
        } else stroke(w, cx, y)
        ctx.fillStyle = cur && !st.hlBox ? st.hlColor : g.color
        ctx.fillText(w, cx, y)
        ctx.restore()
        cx += widths[j] + space
        wi++
      })
    })
    ctx.restore()
    return
  }
  // печатная машинка: видна часть символов
  let budget = st.anim === 'type' ? Math.floor(lines.join('').length * ap) : Infinity
  lines.forEach((full, i) => {
    const line = full.slice(0, Math.max(0, budget))
    budget -= full.length
    const y = y0 + i * lh
    if (st.outline > 0) {
      stroke(line, x, y)
      ctx.shadowColor = 'transparent'
    }
    ctx.fillStyle = g.color
    ctx.fillText(line, x, y)
  })
  ctx.restore()
}
