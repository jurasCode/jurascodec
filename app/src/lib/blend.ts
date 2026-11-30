import type { BlendMode } from '@/store/types'

export const BLEND_MODES: { id: BlendMode; label: string }[] = [
  { id: 'normal', label: 'Обычный' },
  { id: 'multiply', label: 'Умножение' },
  { id: 'screen', label: 'Экран' },
  { id: 'overlay', label: 'Перекрытие' },
  { id: 'soft-light', label: 'Мягкий свет' },
  { id: 'hard-light', label: 'Жёсткий свет' },
  { id: 'darken', label: 'Затемнение' },
  { id: 'lighten', label: 'Замена светлым' },
  { id: 'add', label: 'Добавление' },
  { id: 'color-dodge', label: 'Осветление основы' },
  { id: 'color-burn', label: 'Затемнение основы' },
  { id: 'difference', label: 'Разница' },
  { id: 'color', label: 'Цвет' },
  { id: 'luminosity', label: 'Яркость' },
]

/** Режим наложения → операция canvas. */
export const compositeOp = (b: BlendMode | undefined): GlobalCompositeOperation =>
  !b || b === 'normal' ? 'source-over' : b === 'add' ? 'lighter' : b
