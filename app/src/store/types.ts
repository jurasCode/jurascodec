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
  // прокси — лёгкая копия для плавного превью (рендер всегда из оригинала); в файл проекта не пишется
  proxyUrl?: string | null
  proxyState?: 'none' | 'queued' | 'making' | 'ready' | 'error' // none — проверено, прокси нет
  proxyProgress?: number
  hdr?: boolean // HDR-видео (HLG/PQ): превью идёт по SDR-прокси, чтобы совпадать с рендером
}

export type GeneratorType = 'solid' | 'gradient' | 'text' | 'checker' | 'bars' | 'noise'

/** Параметры титра (генератор «Текст»). Все поля необязательны — значения по умолчанию в TITLE_DEFAULTS. */
export interface TitleStyle {
  anim?: 'none' | 'fade' | 'slide' | 'zoom' | 'type' | 'pop' // анимация появления: проявление, выезд снизу, увеличение, печатная машинка, выпрыгивание
  animDur?: number // длительность анимации, с
  animOut?: boolean // та же анимация в обратную сторону в конце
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
  /** караоке: начало каждого слова текста (с от начала события) — текущее слово подсвечивается */
  words?: number[]
  hlColor?: string // цвет текущего слова (или его плашки)
  hlBox?: boolean // текущее слово на цветной плашке
  hlScale?: number // текущее слово крупнее (1 — как все)
  weight?: number // насыщенность шрифта 100…900 (вместо bold)
  glow?: string // свечение текста этим цветом (неон)
  boxRadius?: number // подложка по каждой строке со скруглением (в долях кегля)
  lineHeight?: number // межстрочный интервал в кеглях (1,2 по умолчанию)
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
  | 'color' // цветокоррекция: экспозиция, баланс белого, lift/gamma/gain, насыщенность
  | 'chromakey' // хромакей: прозрачность по цвету
  | 'curves' // кривые: общая и по каналам R, G, B
  | 'lut' // 3D LUT из файла .cube
  | 'wheels' // цветовые колёса: тени, средние, света
  | 'grade' // профессиональная цветокоррекция (окно «Цветокоррекция»): всё сводится в 3D-таблицу

export interface Fx {
  id: string
  bypass?: boolean
  type: FxType
  amount: number // сила эффекта (у цветокоррекции и хромакея — 0..1, смешивание с исходником)
  params?: Record<string, number | string> // параметры составных эффектов (FX_PARAMS)
  keys?: FxKey[] // ключевые кадры: сила и параметры меняются во времени (t — время внутри события)
}

/** Ключевой кадр эффекта: значения силы и числовых параметров в момент t; строки (кривые, файл LUT) — ступенькой. */
export interface FxKey {
  t: number
  amount: number
  params?: Record<string, number | string>
}

export type TransitionType = 'fade' | 'dip' | 'wipe' | 'iris'
/** Кривая фейда: линейная, быстрая (резкий старт), медленная (плавный старт), плавная (S-образная), резкая. */
export type FadeCurve = 'linear' | 'fast' | 'slow' | 'smooth' | 'sharp'

export type ChannelMode='stereo'|'left'|'right'|'mono'|'swap'
export interface TLEvent {
  id: string
  trackId: string
  kind: TrackKind
  mediaId: string | null
  gen: Generator | null
  adjustment?: boolean // вход эффекта — уже собранное изображение под событием
  name: string
  start: number // позиция на таймлайне, сек
  length: number // длительность на таймлайне, сек
  offset: number // смещение внутри исходника, сек
  fadeIn: number
  fadeOut: number
  /** Ползунок может задать фейд короче автоматического перекрытия. */
  manualFadeIn?: boolean
  manualFadeOut?: boolean
  fadeInType: TransitionType
  fadeOutType: TransitionType
  fadeInCurve?: FadeCurve
  fadeOutCurve?: FadeCurve
  level: number // громкость (аудио) или непрозрачность (видео), 0..1
  fx: Fx[]
  groupId: string | null
  mute: boolean
  rate?: number // скорость воспроизведения события (1 — обычная, 2 — вдвое быстрее, 0,5 — замедление)
  reverse?: boolean // обратное воспроизведение
  pitch?: number // сдвиг высоты звука в полутонах
  preservePitch?: boolean // компенсировать постоянный множитель скорости
  channels?: ChannelMode
  invertPhase?: boolean
  speedEnv?: EnvPoint[] // кривая скорости: t — время внутри события, v — множитель скорости (0,1…4)
  panCrop?: Keyframe[] // Pan/Crop события: ключевые кадры (пусто — без трансформации)
  nestId?: string // вложенный таймлайн: событие показывает Doc.nests[nestId], offset — время внутри него
  takes?: Take[] // дубли / ракурсы мультикамеры; активный — takeIndex (его mediaId и offset — у события)
  takeIndex?: number
}

/** Дубль события (ракурс мультикамеры): источник и где он стоит на общей шкале. */
export interface Take {
  mediaId: string
  name: string
  start: number // позиция начала исходника на таймлайне (после синхронизации)
  offset: number // время исходника в момент start
}

/** Вложенный таймлайн: свои дорожки и события, время с нуля. */
export interface Nest {
  id: string
  name: string
  tracks: Track[]
  events: TLEvent[]
  markers?: Marker[]
  regions?: Region[]
  shorts?: ShortClip[]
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
  videoFx?: Fx[] // применяются ко всем клипам дорожки после эффектов события
  afx?: AudioFx[] // цепочка аудиоэффектов дорожки (аудио)
  blend?: BlendMode // режим наложения видеодорожки на нижние (по умолчанию обычный)
  busId?: string | null // аудиодорожка идёт в шину микшера (нет — сразу в мастер)
}

/** Шина микшера: группа дорожек с общим уровнем, выключением и эффектами; выход — в мастер. */
export interface Bus {
  id: string
  name: string
  level: number
  mute: boolean
  afx?: AudioFx[]
  color: string
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'add'
  | 'difference'
  | 'soft-light'
  | 'hard-light'
  | 'color-dodge'
  | 'color-burn'
  | 'color'
  | 'luminosity'

export type AudioFxType = 'eq' | 'highpass' | 'comp' | 'limiter' | 'gate' | 'reverb' | 'delay' | 'denoise'

/** Аудиоэффект дорожки; параметры — AFX_PARAMS в lib/audiofx.ts. */
export interface AudioFx {
  id: string
  type: AudioFxType
  params: Record<string, number>
  bypass?: boolean
}

export interface Marker {
  id: string
  time: number
  label: string
  color?: string // цвет флажка (по умолчанию оранжевый)
}

export interface Region {
  id: string
  start: number
  end: number
  label: string
  color?: string // цвет региона (по умолчанию зелёный)
}

/** Часть состояния, которая попадает в undo/redo и в файл проекта. */
export interface MediaRange { id:string; mediaId:string; name:string; in:number; out:number }
export interface MediaBin { id:string; name:string; ids:string[] }
export interface MediaLibrary { bins:MediaBin[]; favorites:string[]; ranges:MediaRange[] }

export interface Doc {
  library?: MediaLibrary
  tracks: Track[]
  events: TLEvent[]
  markers: Marker[]
  regions: Region[]
  nests?: Record<string, Nest> // вложенные таймлайны проекта
  buses?: Bus[] // шины микшера
  shorts?: ShortClip[] // ролики Студии Shorts (вертикальные фрагменты таймлайна)
}

/** Вертикальный ролик Студии Shorts: отрезок основного таймлайна, перекадрированный в 9:16. */
export interface ShortClip {
  id: string
  name: string
  start: number
  end: number
  /** fill — заполнить кадр (обрезка по бокам), blur — целиком на размытом фоне, fit — целиком на чёрном */
  mode: 'fill' | 'blur' | 'fit'
  /** куда смотрит кадр по горизонтали: −1 левый край … 0 центр … 1 правый край */
  focus: number
  /** дополнительное увеличение (1 — без увеличения) */
  zoom: number
  /** размытие фона, пикс. */
  blur: number
  /** авто-кадр: центр главного (лицо/объект) по времени, t — от начала ролика, x — 0..1 по ширине кадра проекта */
  track?: { t: number; x: number }[]
  /** субтитры ролика: время от начала ролика (можно править текст) */
  subs?: ShortSub[]
  subStyle?: SubStyleId
  /** положение (центр по высоте 0..1) и размер субтитров (1 — как в шаблоне) */
  subLook?: { y: number; size: number }
  /** рекламный баннер (стоп-кадр с картинкой и текстом) */
  banner?: ShortBanner
  /** публикация: заголовок, описание, теги */
  pub?: { title: string; desc: string; tags: string }
}

export type SubStyleId = 'classic' | 'yellow' | 'pill' | 'box' | 'neon' | 'word'

/** Фраза субтитров ролика: время от начала ролика; words — начало каждого слова (для подсветки) */
export interface ShortSub {
  start: number
  end: number
  text: string
  words?: number[]
}

export type BannerLayout = 'card' | 'bar' | 'full'
export type AiProvider = 'gemini' | 'openai' | 'mac'

export interface ShortBanner {
  at: number // момент ролика, с
  dur: number // длительность, с
  freeze: boolean // остановить кадр (ролик удлиняется на dur), иначе поверх идущего видео
  title: string
  subtitle: string
  cta: string // призыв: «Ссылка в описании»
  mediaId?: string // картинка или видео (сгенерированное или из файла) в медиатеке
  visual?: 'image' | 'video' // что генерировать для рекламы: картинку или вертикальное видео 9:16
  paid: boolean // пометка «Реклама» в кадре и платное размещение при загрузке
  layout?: BannerLayout // макет: карточка по центру, плашка снизу, картинка на весь экран
  voice?: { text: string; mediaId?: string; engine?: AiProvider } // озвучка рекламы (файл в медиатеке)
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

export type DockTab = 'details' | 'mixer' | 'media' | 'trimmer' | 'explorer' | 'transitions' | 'fx' | 'generators' | 'notes'
