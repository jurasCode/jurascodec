export type TrackKind = 'video' | 'audio'
export type MediaKind = 'video' | 'audio' | 'image'

export interface MediaItem {
  id: string
  name: string
  kind: MediaKind
  url: string | null // null — медиа офлайн (файл не найден после загрузки проекта)
  path?: string | null // путь к файлу на диске (настольная версия)
  size: number
  mime: string
  duration: number // сек; для изображений — Infinity
  width: number
  height: number
  hasVideo: boolean
  hasAudio: boolean
  thumbs: { t: number; src: string }[]
  peaks: Float32Array | null // абсолютные пики, peaksRate значений в секунду
  peaksRate: number
  status: 'loading' | 'ready' | 'error' | 'offline'
  error?: string // причина, если файл не удалось прочитать
}

export type GeneratorType = 'solid' | 'gradient' | 'text' | 'checker' | 'bars' | 'noise'

/** Параметры титра (генератор «Текст»). Все поля необязательны — значения по умолчанию в TITLE_DEFAULTS. */
export interface TitleStyle {
  font?: string // семейство шрифта
  size?: number // высота строки в долях высоты кадра (0,11 ≈ кегль 120 для 1080p)
  x?: number // позиция центра/края текста 0..1 по ширине кадра
  y?: number // позиция центра блока 0..1 по высоте кадра
  align?: 'left' | 'center' | 'right'
  bold?: boolean
  italic?: boolean
  outline?: number // толщина обводки в долях размера шрифта (0 — нет)
  outlineColor?: string
  shadow?: boolean
  box?: boolean // полупрозрачная подложка под текстом
  boxColor?: string
}

export interface Generator extends TitleStyle {
  type: GeneratorType
  color: string
  color2: string
  text: string
}

export type FxType =
  | 'brightness'
  | 'contrast'
  | 'saturate'
  | 'grayscale'
  | 'sepia'
  | 'blur'
  | 'invert'
  | 'hue'

export interface Fx {
  id: string
  type: FxType
  amount: number
}

export type TransitionType = 'fade' | 'dip' | 'wipe' | 'iris'

export interface TLEvent {
  id: string
  trackId: string
  kind: TrackKind
  mediaId: string | null
  gen: Generator | null
  name: string
  start: number // позиция на таймлайне, сек
  length: number // длительность на таймлайне, сек
  offset: number // смещение внутри исходника, сек
  fadeIn: number
  fadeOut: number
  fadeInType: TransitionType
  fadeOutType: TransitionType
  level: number // громкость (аудио) или непрозрачность (видео), 0..1
  fx: Fx[]
  groupId: string | null
  mute: boolean
  rate?: number // скорость воспроизведения события (1 — обычная, 2 — вдвое быстрее, 0,5 — замедление)
  panCrop?: Keyframe[] // Pan/Crop события: ключевые кадры (пусто — без трансформации)
}

/** Точка огибающей: t — время таймлайна (сек), v — значение. */
export interface EnvPoint {
  t: number
  v: number
}

/** Трансформация кадра: x, y — смещение в долях кадра, scale — масштаб, rotation — градусы. */
export interface Motion {
  x: number
  y: number
  scale: number
  rotation: number
  cropL?: number // обрезка слева/сверху/справа/снизу, доли исходного кадра 0..1
  cropT?: number
  cropR?: number
  cropB?: number
  // маска Pan/Crop: фигура в долях кадра (центр, размер), растушёвка, инверсия
  mask?: MaskShape
  maskX?: number
  maskY?: number
  maskW?: number
  maskH?: number
  maskFeather?: number
  maskInvert?: boolean
}

export type MaskShape = 'none' | 'rect' | 'ellipse'

/**
 * Ключевой кадр Pan/Crop. У каждой группы параметров (положение, масштаб, поворот, обрезка, маска) свои ключи:
 * ключ хранит только те поля, которые в нём заданы, и интерполяция идёт по каждому полю отдельно.
 */
export type Keyframe = { t: number } & Partial<Motion>

export interface Track {
  id: string
  kind: TrackKind
  name: string
  mute: boolean
  solo: boolean
  level: number // громкость / композитный уровень 0..1
  pan: number // -1..1 (только аудио)
  color: string
  height: number
  levelEnv?: EnvPoint[] | null // огибающая громкости (аудио) или композитного уровня (видео)
  panEnv?: EnvPoint[] | null // огибающая панорамы (аудио)
  motion?: Motion // Track Motion (видео)
}

export interface Marker {
  id: string
  time: number
  label: string
}

export interface Region {
  id: string
  start: number
  end: number
  label: string
}

/** Часть состояния, которая попадает в undo/redo и в файл проекта. */
export interface Doc {
  tracks: Track[]
  events: TLEvent[]
  markers: Marker[]
  regions: Region[]
}

export interface ProjectSettings {
  name: string
  width: number
  height: number
  fps: number
  sampleRate: number
}

export type PreviewQuality = 'draft' | 'preview' | 'good' | 'best'
export type PreviewSize = 'auto' | 'full' | 'half' | 'quarter'

export type DockTab = 'media' | 'trimmer' | 'explorer' | 'transitions' | 'fx' | 'generators' | 'notes'
