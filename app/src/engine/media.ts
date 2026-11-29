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

/** Источник данных файла: File из браузера или файл на диске по пути (настольная версия). */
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

async function probeVideo(id: string, url: string) {
  const v = document.createElement('video')
  v.muted = true
  v.preload = 'auto'
  v.src = url
  await once(v, 'loadedmetadata')
  const duration = v.duration
  const width = v.videoWidth
  const height = v.videoHeight
  patchMedia(id, { duration, width, height, hasVideo: width > 0 })

  // миниатюры: примерно одна на 2 секунды, не больше 40
  const count = Math.max(1, Math.min(40, Math.ceil(duration / 2)))
  const tw = 160
  const th = Math.max(1, Math.round((tw * height) / Math.max(1, width)))
  const canvas = document.createElement('canvas')
  canvas.width = tw
  canvas.height = th
  const ctx = canvas.getContext('2d')!
  const thumbs: { t: number; src: string }[] = []
  for (let i = 0; i < count; i++) {
    const t = Math.min(duration - 0.05, (i / count) * duration + 0.01)
    v.currentTime = Math.max(0, t)
    try {
      await once(v, 'seeked', 5000)
    } catch {
      break
    }
    ctx.drawImage(v, 0, 0, tw, th)
    thumbs.push({ t, src: canvas.toDataURL('image/jpeg', 0.7) })
    if (i === 0 || i % 5 === 4) patchMedia(id, { thumbs: [...thumbs] })
  }
  patchMedia(id, { thumbs })
  v.removeAttribute('src')
  v.load()
}

async function probeImage(id: string, url: string) {
  const img = new Image()
  img.src = url
  await img.decode()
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

/** Импорт файлов из браузера (веб-версия). Офлайн-медиа с тем же именем и размером переподключаются. */
export async function importFiles(files: File[]): Promise<string[]> {
  const ids: string[] = []
  const jobs: Promise<void>[] = []
  for (const file of files) {
    const kind = detectKind(file)
    if (!kind) continue
    const url = URL.createObjectURL(file)
    const existing = useEditor
      .getState()
      .media.find((m) => m.status === 'offline' && m.name === file.name && m.size === file.size)
    const id = existing?.id ?? uid()
    ids.push(id)
    if (existing) patchMedia(id, { url, status: 'loading' })
    else useEditor.setState((s) => ({ media: [...s.media, newItem(id, file.name, kind, url, file.size, file.type, null)] }))
    jobs.push(analyze(id, { size: file.size, buffer: () => file.arrayBuffer() }, kind, url))
  }
  await Promise.all(jobs)
  return ids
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

/** Импорт файлов с диска по путям (настольная версия) — медиа переживает перезапуск и открытие проекта. */
export async function importPaths(paths: string[]): Promise<string[]> {
  const sizes = await statPaths(paths)
  const ids: string[] = []
  const jobs: Promise<void>[] = []
  paths.forEach((path, i) => {
    const size = sizes[i]
    const name = baseName(path)
    const kind = detectKind({ name, type: '' })
    if (size === null || !kind) return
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
  return ids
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
  // медиа без пути (из веб-версии) тоже считаются отсутствующими
  for (const m of useEditor.getState().media) if (m.status === 'offline' && !m.path && !missing.includes(m.id)) missing.push(m.id)
  return missing
}

async function analyze(id: string, src: Source, kind: MediaKind, url: string) {
  try {
    if (kind === 'image') return await probeImage(id, url)
    const peaksJob = computePeaks(src)
    if (kind === 'video') await probeVideo(id, url)
    const p = await peaksJob
    if (kind === 'audio') {
      if (!p) throw new Error('decode failed')
      patchMedia(id, { duration: p.duration, peaks: p.peaks, hasAudio: true, hasVideo: false, status: 'ready' })
    } else {
      // нет декодируемой аудиодорожки → видео без звука (для очень больших файлов считаем, что звук есть)
      const hasAudio = p !== null || src.size > MAX_DECODE_BYTES
      patchMedia(id, { peaks: p?.peaks ?? null, hasAudio, status: 'ready' })
    }
  } catch {
    patchMedia(id, { status: 'error' })
  }
}

export function removeMedia(id: string) {
  const s = useEditor.getState()
  const m = s.media.find((x) => x.id === id)
  if (m?.url?.startsWith('blob:')) URL.revokeObjectURL(m.url)
  useEditor.setState({ media: s.media.filter((x) => x.id !== id) })
}

/** Открыть системный диалог выбора файлов (веб-версия). */
export function pickFiles(accept = 'video/*,audio/*,image/*'): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.accept = accept
    input.onchange = () => resolve([...(input.files ?? [])])
    input.click()
  })
}

export const MEDIA_EXTENSIONS = [
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi', 'mts', 'm2ts', '3gp',
  'mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'opus', 'aif', 'aiff', 'caf',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff',
]

/** Диалог выбора медиа и импорт: в настольной версии — нативный диалог macOS с путями. */
export async function pickAndImport(): Promise<string[]> {
  const { isTauri } = await import('@/lib/native')
  if (!isTauri) return importFiles(await pickFiles())
  const { open } = await import('@tauri-apps/plugin-dialog')
  const sel = await open({ multiple: true, filters: [{ name: 'Медиафайлы', extensions: MEDIA_EXTENSIONS }] })
  if (!sel) return []
  return importPaths(Array.isArray(sel) ? sel : [sel])
}

/**
 * Файлы, перетащенные из Finder. Браузерный движок не сообщает путь, поэтому в настольной версии
 * путь ищется через Spotlight по имени и размеру — тогда файл не потеряется после перезапуска.
 */
export async function importDropped(files: File[]): Promise<string[]> {
  const { isTauri } = await import('@/lib/native')
  const media = files.filter((f) => detectKind(f))
  if (!isTauri || !media.length) return importFiles(media)
  const { invoke } = await import('@tauri-apps/api/core')
  let found: (string | null)[] = []
  try {
    found = await invoke<(string | null)[]>('locate_files', { items: media.map((f) => ({ name: f.name, size: f.size })) })
  } catch {
    found = media.map(() => null)
  }
  const byPath = await importPaths(found.filter((p): p is string => !!p))
  const rest = media.filter((_, i) => !found[i])
  const temp = rest.length ? await importFiles(rest) : []
  if (rest.length) {
    const { toast } = await import('sonner')
    toast.warning('Не удалось определить расположение файла', {
      description: `${rest.map((f) => f.name).join(', ')} — будет доступен до закрытия программы. Добавьте через «Импорт медиа», чтобы он сохранился в проекте.`,
    })
  }
  // порядок как при перетаскивании
  const out: string[] = []
  let a = 0
  let b = 0
  media.forEach((_, i) => {
    const id = found[i] ? byPath[a++] : temp[b++]
    if (id) out.push(id)
  })
  return out
}
