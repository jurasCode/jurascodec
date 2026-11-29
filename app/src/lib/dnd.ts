import type { FxType, Generator, TransitionType } from '@/store/types'

export const DND = {
  media: 'application/x-jc-media',
  fx: 'application/x-jc-fx',
  transition: 'application/x-jc-transition',
  generator: 'application/x-jc-generator',
} as const

export const FX_LIST: { type: FxType; label: string }[] = [
  { type: 'brightness', label: 'Яркость' },
  { type: 'contrast', label: 'Контраст' },
  { type: 'saturate', label: 'Насыщенность' },
  { type: 'grayscale', label: 'Чёрно-белое' },
  { type: 'sepia', label: 'Сепия' },
  { type: 'hue', label: 'Сдвиг оттенка' },
  { type: 'invert', label: 'Инверсия' },
  { type: 'blur', label: 'Размытие' },
]

export const FX_RANGE: Record<FxType, [number, number, number]> = {
  brightness: [0, 3, 0.01],
  contrast: [0, 3, 0.01],
  saturate: [0, 4, 0.01],
  grayscale: [0, 1, 0.01],
  sepia: [0, 1, 0.01],
  hue: [-180, 180, 1],
  invert: [0, 1, 0.01],
  blur: [0, 40, 0.5],
}

export const fxLabel = (t: FxType) => FX_LIST.find((f) => f.type === t)?.label ?? t

export const TRANSITIONS: { type: TransitionType; label: string; hint: string }[] = [
  { type: 'fade', label: 'Наплыв', hint: 'Плавное растворение' },
  { type: 'dip', label: 'Через чёрное', hint: 'Затемнение и проявление' },
  { type: 'wipe', label: 'Шторка', hint: 'Слева направо' },
  { type: 'iris', label: 'Диафрагма', hint: 'Круг из центра' },
]

export const GENERATORS: { label: string; gen: Generator }[] = [
  { label: 'Текст', gen: { type: 'text', color: '#ffffff', color2: '#000000', text: 'Заголовок' } },
  { label: 'Сплошной чёрный', gen: { type: 'solid', color: '#000000', color2: '#000000', text: '' } },
  { label: 'Сплошной белый', gen: { type: 'solid', color: '#ffffff', color2: '#ffffff', text: '' } },
  { label: 'Градиент', gen: { type: 'gradient', color: '#3a2b8c', color2: '#e05a7a', text: '' } },
  { label: 'Шахматка', gen: { type: 'checker', color: '#d0d0d0', color2: '#808080', text: '' } },
  { label: 'Цветные полосы', gen: { type: 'bars', color: '#000000', color2: '#000000', text: '' } },
  { label: 'Шум', gen: { type: 'noise', color: '#000000', color2: '#000000', text: '' } },
]
