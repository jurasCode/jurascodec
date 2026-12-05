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
  { type: 'color', label: 'Цветокоррекция' },
  { type: 'chromakey', label: 'Хромакей' },
  { type: 'curves', label: 'Кривые' },
  { type: 'lut', label: 'LUT (.cube)' },
  { type: 'wheels', label: 'Цветовые колёса' },
  { type: 'grade', label: 'Цветокоррекция (профи)' },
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
  color: [0, 1, 0.01],
  chromakey: [0, 1, 0.01],
  curves: [0, 1, 0.01],
  lut: [0, 1, 0.01],
  wheels: [0, 1, 0.01],
  grade: [0, 1, 0.01],
}

/** Параметры составных эффектов: ключ, подпись, мин, макс, шаг, по умолчанию. Цвет — строка '#rrggbb'. */
export interface FxParam {
  k: string
  label: string
  min?: number
  max?: number
  step?: number
  def: number | string
  color?: boolean
  /** особый редактор: кривые или выбор файла */
  kind?: 'curves' | 'file' | 'wheel'
}
export const FX_PARAMS: Partial<Record<FxType, FxParam[]>> = {
  color: [
    { k: 'exposure', label: 'Экспозиция', min: -3, max: 3, step: 0.01, def: 0 },
    { k: 'contrast', label: 'Контраст', min: 0, max: 2, step: 0.01, def: 1 },
    { k: 'saturation', label: 'Насыщенность', min: 0, max: 2, step: 0.01, def: 1 },
    { k: 'temperature', label: 'Температура', min: -1, max: 1, step: 0.01, def: 0 },
    { k: 'tint', label: 'Оттенок', min: -1, max: 1, step: 0.01, def: 0 },
    { k: 'lift', label: 'Тени (lift)', min: -0.5, max: 0.5, step: 0.005, def: 0 },
    { k: 'gamma', label: 'Средние (gamma)', min: 0.2, max: 3, step: 0.01, def: 1 },
    { k: 'gain', label: 'Света (gain)', min: 0, max: 2, step: 0.01, def: 1 },
  ],
  curves: [{ k: 'pts', label: 'Кривые', def: '', kind: 'curves' }],
  lut: [{ k: 'file', label: 'Файл LUT', def: '', kind: 'file' }],
  // колесо хранит три числа: <k>X, <k>Y — сдвиг цвета по кругу, <k>L — яркость диапазона
  wheels: [
    { k: 'lift', label: 'Тени', def: 0, kind: 'wheel' },
    { k: 'gamma', label: 'Средние', def: 0, kind: 'wheel' },
    { k: 'gain', label: 'Света', def: 0, kind: 'wheel' },
  ],
  chromakey: [
    { k: 'key', label: 'Цвет фона', def: '#00ff00', color: true },
    { k: 'tolerance', label: 'Допуск', min: 0, max: 1, step: 0.005, def: 0.3 },
    { k: 'softness', label: 'Мягкость края', min: 0, max: 1, step: 0.005, def: 0.1 },
    { k: 'spill', label: 'Подавление ореола', min: 0, max: 1, step: 0.01, def: 0.5 },
  ],
}

export const fxParam = (f: { type: FxType; params?: Record<string, number | string> }, k: string) =>
  f.params?.[k] ?? FX_PARAMS[f.type]?.find((p) => p.k === k)?.def ?? 0

/** Эффекты, которые считаются только попиксельно (нет аналога в CSS filter). */
export const PIXEL_ONLY_FX: FxType[] = ['color', 'chromakey', 'curves', 'lut', 'wheels', 'grade']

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
