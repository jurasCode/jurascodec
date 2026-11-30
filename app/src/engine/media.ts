import { uid, useEditor } from '@/store/editor'
import type { MediaItem, MediaKind } from '@/store/types'

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|avi|mts|m2ts|3gp|hevc)$/i
const AUDIO_EXT = /\.(mp3|wav|aac|m4a|flac|ogg|opus|aif|aiff|caf|wma)$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|heic|heif|bmp|svg|tiff?)$/i

export function detectKind(f: { type: string; name: string }): MediaKind | null {
  if (f.type.startsWith("video/") || VIDEO_EXT.test(f.name)) return "video"
  if (f.type.startsWith("audio/") || AUDIO_EXT.test(f.name)) return "audio"
  if (f.type.startsWith("image/") || IMAGE_EXT.test(f.name)) return "image"
  return null
}

/** Источник данных файла на диске: размер и чтение содержимого (для волновой формы). */
interface Source {
  size: number
  buffer: () => Promise<ArrayBuffer>
}

function patchMedia(id: string, patch: Partial<MediaItem>) {
  useEditor.setState((s) => ({ media: s.media.map((m) => (m.id === id ? { ...m, ...patch } : m)) }))
}

let audioCtx: OfflineAudioContext | null = null
function decoder() {
  // OfflineAudioContext не требует жеста пользователя и не занимает аудиоустройство
  audioCtx ??= new OfflineAudioContext(2, 1, 48000)
  return audioCtx
}

const PEAKS_RATE = 200 // значений в секунду
const MAX_DECODE_BYTES = 1024 * 1024 * 1024

/** Волна звука: для файла с диска — нативно и без ограничения размера, иначе — декодированием в окне. */
async function peaksFor(id: string, src: Source) {
  const path = useEditor.getState().media.find((m) => m.id === id)?.path
  if (path) {
    const { invoke } = await import('@tauri-apps/api/core')
    const raw = await invoke<ArrayBuffer>('jc_peaks', { path, rate: PEAKS_RATE }).catch(() => null)
    if (raw && raw.byteLength >= 4) return patchMedia(id, { peaks: new Float32Array(raw) })
  }
  const p = await computePeaks(src)
  if (p) patchMedia(id, { peaks: p.peaks })
}

async function computePeaks(src: Source): Promise<{ peaks: Float32Array; duration: number } | null> {
  if (src.size > MAX_DECODE_BYTES) return null
  try {
    const buf = await decoder().decodeAudioData(await src.buffer())
    const n = Math.ceil(buf.duration * PEAKS_RATE)
    const peaks = new Float32Array(n)
    const step = buf.sampleRate / PEAKS_RATE
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const data = buf.getChannelData(c)
      for (let i = 0; i < n; i++) {
        let max = 0
        const from = Math.floor(i * step)
        const to = Math.min(data.length, Math.floor((i + 1) * step))
        for (let j = from; j < to; j++) {
          const v = data[j] < 0 ? -data[j] : data[j]
          if (v > max) max = v
        }
        if (max > peaks[i]) peaks[i] = max
      }
    }
    return { peaks, duration: buf.duration }
  } catch {
    return null
  }
}

function once<T extends keyof HTMLMediaElementEventMap>(el: HTMLMediaElement, ev: T, timeout = 15000) {
  return new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), timeout)
    el.addEventListener(
      ev,
      () => {
        clearTimeout(t)
        resolve()
      },
      { once: true },
    )
    el.addEventListener('error', () => reject(new Error('media error')), { once: true })
  })
}

/** Метаданные видео: длительность и размер кадра (быстро — только заголовок файла). */
async function probeVideoMeta(id: string, url: string) {
  const v = document.createElement('video')
  v.muted = true
  v.preload = 'metadata'
  v.src = url
  await once(v, 'loadedmetadata')
  if (!Number.isFinite(v.duration) || v.duration <= 0) throw new Error('не удалось определить длительность видео')
  patchMedia(id, { duration: v.duration, width: v.videoWidth, height: v.videoHeight, hasVideo: v.videoWidth > 0 })
  v.removeAttribute('src')
  v.load()
}

/** Миниатюры видео в фоне: примерно одна на 2 секунды, не больше 40. */
async function probeVideoThumbs(id: string, url: string) {
  const m = useEditor.getState().media.find((x) => x.id === id)
  if (!m || !m.width) return
  const v = document.createElement('video')
  v.muted = true
  v.preload = 'auto'
  v.src = url
  try {
    await once(v, 'loadeddata')
    const count = Math.max(1, Math.min(40, Math.ceil(m.duration / 2)))
    const tw = 160
    const th = Math.max(1, Math.round((tw * m.height) / Math.max(1, m.width)))
    const canvas = document.createElement('canvas')
    canvas.width = tw
    canvas.height = th
    const ctx = canvas.getContext('2d')!
    const thumbs: { t: number; src: string }[] = []
    for (let i = 0; i < count; i++) {
      const t = Math.min(m.duration - 0.05, (i / count) * m.duration + 0.01)
      v.currentTime = Math.max(0, t)
      await once(v, 'seeked', 5000)
      ctx.drawImage(v, 0, 0, tw, th)
      thumbs.push({ t, src: canvas.toDataURL('image/jpeg', 0.7) })
      if (i === 0 || i % 5 === 4) patchMedia(id, { thumbs: [...thumbs] })
    }
    patchMedia(id, { thumbs })
  } catch {
    /* без миниатюр — не ошибка */
  } finally {
    v.removeAttribute('src')
    v.load()
  }
}

/** Длительность аудио по заголовку файла. */
async function probeAudioMeta(url: string) {
  const a = document.createElement('audio')
  a.preload = 'metadata'
  a.src = url
  await once(a, 'loadedmetadata')
  const d = a.duration
  a.removeAttribute('src')
  a.load()
  if (!Number.isFinite(d) || d <= 0) throw new Error('не удалось определить длительность звука')
  return d
}

/** Есть ли в видеофайле звуковая дорожка — по заголовку контейнера, без декодирования. */
async function videoHasAudio(url: string): Promise<boolean | null> {
  try {
    const { Input, UrlSource, ALL_FORMATS } = await import('mediabunny')
    const input = new Input({ source: new UrlSource(url), formats: ALL_FORMATS })
    const track = await input.getPrimaryAudioTrack()
    input.dispose?.()
    return !!track
  } catch {
    return null
  }
}

// Картинки с диска WebKit считает «чужими» и не даёт читать их пиксели (миниатюры, эффекты, рендер).
// Поэтому картинка загружается в память и используется локальная ссылка blob:.
const imageUrls = new Map<string, Promise<string>>()
export function imageObjectUrl(mediaId: string, url: string): Promise<string> {
  let p = imageUrls.get(mediaId)
  if (!p) {
    p = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`файл недоступен (${r.status})`)
        return r.blob()
      })
      .then((b) => URL.createObjectURL(b))
    imageUrls.set(mediaId, p)
    p.catch(() => imageUrls.delete(mediaId))
  }
  return p
}

async function probeImage(id: string, url: string) {
  const img = new Image()
  img.src = await imageObjectUrl(id, url)
  try {
    await img.decode()
  } catch {
    throw new Error('формат изображения не поддерживается')
  }
  const tw = 160
  const th = Math.max(1, Math.round((tw * img.naturalHeight) / Math.max(1, img.naturalWidth)))
  const c = document.createElement('canvas')
  c.width = tw
  c.height = th
  c.getContext('2d')!.drawImage(img, 0, 0, tw, th)
  patchMedia(id, {
    width: img.naturalWidth,
    height: img.naturalHeight,
    thumbs: [{ t: 0, src: c.toDataURL('image/jpeg', 0.8) }],
    status: 'ready',
  })
}

function newItem(id: string, name: string, kind: MediaKind, url: string, size: number, mime: string, path: string | null): MediaItem {
  return {
    id,
    name,
    kind,
    url,
    path,
    size,
    mime,
    duration: kind === 'image' ? Infinity : 0,
    width: 0,
    height: 0,
    hasVideo: kind !== 'audio',
    hasAudio: kind !== 'image',
    thumbs: [],
    peaks: null,
    peaksRate: PEAKS_RATE,
    status: 'loading',
  }
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p

async function assetUrl(path: string) {
  const { convertFileSrc } = await import('@tauri-apps/api/core')
  return convertFileSrc(path)
}

async function statPaths(paths: string[]): Promise<(number | null)[]> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<(number | null)[]>('stat_paths', { paths })
}

/** Импорт файлов с диска по путям — медиа переживает перезапуск и открытие проекта. */
export async function importPaths(paths: string[]): Promise<string[]> {
  const sizes = await statPaths(paths)
  const ids: string[] = []
  const jobs: Promise<void>[] = []
  const skipped: string[] = []
  paths.forEach((path, i) => {
    const size = sizes[i]
    const name = baseName(path)
    const kind = detectKind({ name, type: '' })
    if (size === null || !kind) {
      skipped.push(size === null ? `${name} — файл не найден` : `${name} — этот тип файлов не поддерживается`)
      return
    }
    const s = useEditor.getState()
    const existing = s.media.find((m) => m.path === path) ?? s.media.find((m) => m.status === 'offline' && m.name === name && m.size === size)
    const id = existing?.id ?? uid()
    ids.push(id)
    jobs.push(
      (async () => {
        const url = await assetUrl(path)
        if (existing) {
          if (existing.status === 'ready' && existing.path === path) return
          patchMedia(id, { url, path, size, status: 'loading' })
        } else useEditor.setState((st) => ({ media: [...st.media, newItem(id, name, kind, url, size, '', path)] }))
        await analyze(id, { size, buffer: async () => (await fetch(url)).arrayBuffer() }, kind, url)
      })(),
    )
  })
  await Promise.all(jobs)
  const failed = useEditor.getState().media.filter((m) => ids.includes(m.id) && m.status === 'error')
  if (failed.length || skipped.length) {
    const { toast } = await import('sonner')
    for (const msg of skipped) toast.error('Файл не добавлен', { description: msg })
    for (const m of failed) toast.error(`Не удалось добавить «${m.name}»`, { description: m.error ?? 'формат не поддерживается' })
  }
  return ids.filter((id) => !failed.some((m) => m.id === id))
}

/** Подключить офлайн-медиа к файлу по пути (проверка наличия выполняется заранее). */
export async function relinkMedia(id: string, path: string) {
  const [size] = await statPaths([path])
  const m = useEditor.getState().media.find((x) => x.id === id)
  if (size === null || !m) return false
  const url = await assetUrl(path)
  patchMedia(id, { url, path, size, status: 'loading', thumbs: [], peaks: null })
  await analyze(id, { size, buffer: async () => (await fetch(url)).arrayBuffer() }, m.kind, url)
  return true
}

/** Проверить, какие файлы проекта есть на диске: найденные подключаются, возвращаются отсутствующие. */
export async function reconnectProjectMedia(): Promise<string[]> {
  const offline = useEditor.getState().media.filter((m) => m.status === 'offline' && m.path)
  if (!offline.length) return useEditor.getState().media.filter((m) => m.status === 'offline').map((m) => m.id)
  const sizes = await statPaths(offline.map((m) => m.path!))
  const missing: string[] = []
  await Promise.all(
    offline.map(async (m, i) => {
      if (sizes[i] === null) missing.push(m.id)
      else await relinkMedia(m.id, m.path!)
    }),
  )
  // медиа без пути (проекты ранних версий) тоже считаются отсутствующими
  for (const m of useEditor.getState().media) if (m.status === 'offline' && !m.path && !missing.includes(m.id)) missing.push(m.id)
  return missing
}

/**
 * Анализ файла. Медиа становится «готовым» сразу, как только известна длительность —
 * его можно ставить на таймлайн; миниатюры и волновая форма дорисовываются в фоне.
 */
async function analyze(id: string, src: Source, kind: MediaKind, url: string) {
  try {
    if (kind === 'image') return await probeImage(id, url)
    if (kind === 'audio') {
      const duration = await probeAudioMeta(url)
      patchMedia(id, { duration, hasAudio: true, hasVideo: false, status: 'ready' })
      void peaksFor(id, src)
      return
    }
    await probeVideoMeta(id, url)
    const hasAudio = (await videoHasAudio(url)) ?? true
    patchMedia(id, { hasAudio, status: 'ready' })
    void probeVideoThumbs(id, url)
    if (hasAudio) void peaksFor(id, src)
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    patchMedia(id, { status: 'error', error })
    void import('@/lib/log').then(({ log }) => log('import: ошибка', { url, kind, error }))
  }
}

export function removeMedia(id: string) {
  const s = useEditor.getState()
  useEditor.setState({ media: s.media.filter((x) => x.id !== id) })
}

export const MEDIA_EXTENSIONS = [
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'mts', 'm2ts', '3gp',
  'mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'opus', 'aif', 'aiff', 'caf',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff',
]

/** Диалог выбора медиа (macOS) и импорт. */
export async function pickAndImport(): Promise<string[]> {
  const { open } = await import('@tauri-apps/plugin-dialog')
  const sel = await open({ multiple: true, filters: [{ name: 'Медиафайлы', extensions: MEDIA_EXTENSIONS }] })
  if (!sel) return []
  return importPaths(Array.isArray(sel) ? sel : [sel])
}

/**
 * Файлы, перетащенные из Finder. Движок окна не сообщает путь, поэтому он находится
 * через Spotlight по имени и размеру — тогда файл сохраняется в проекте.
 */
export async function importDropped(files: File[]): Promise<string[]> {
  const media = files.filter((f) => detectKind(f))
  if (!media.length) return []
  const { invoke } = await import('@tauri-apps/api/core')
  const found: (string | null)[] = await invoke<(string | null)[]>("locate_files", { items: media.map((f) => ({ name: f.name, size: f.size })) }).catch(
    () => media.map(() => null),
  )
  const paths = found.filter((p): p is string => !!p)
  const lost = media.filter((_, i) => !found[i])
  if (lost.length) {
    const { toast } = await import('sonner')
    toast.error('Не удалось найти файл на диске', {
      description: `${lost.map((f) => f.name).join(', ')} — добавьте через «Импорт медиа» (⌘I).`,
    })
  }
  return importPaths(paths)
}
