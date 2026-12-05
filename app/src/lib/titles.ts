import type { TitleStyle } from '@/store/types'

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
