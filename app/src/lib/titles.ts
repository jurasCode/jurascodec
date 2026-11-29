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
}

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
