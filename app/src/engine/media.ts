import { nativeThumbs, overviewTimes } from './thumbnails'
import { convertFileSrc } from '@tauri-apps/api/core'
import { waitMediaReady } from '@/lib/log'
import { mediaById, removeProjectMedia, uid, useEditor } from '@/store/editor'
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

function patchMedia(id: string, patch: Partial<MediaItem>, expectedUrl?: string) {
  const item = mediaById(id)
  if (!item || (expectedUrl && item.url !== expectedUrl)) return
  useEditor.setState((s) => ({ media: s.media.map((m) => (m === item ? { ...m, ...patch } : m)) }))
}

// Импорт папки не должен запускать десятки декодеров одновременно с предпросмотром.
const background: (() => Promise<void>)[] = []
let running = 0
function enqueue(job: () => Promise<void>) {
  background.push(job)
  const run = async () => {
    running++
    try {
      while (background.length) await background.shift()!().catch(() => {})
    } finally {
      running--
    }
  }
  if (running < 2) void run()
}

let audioCtx: OfflineAudioContext | null = null
function decoder() {
  // OfflineAudioContext не требует жеста пользователя и не занимает аудиоустройство
  audioCtx ??= new OfflineAudioContext(2, 1, 48000)
  return audioCtx
}

const PEAKS_RATE = 200 // значений в секунду
const MAX_DECODE_BYTES = 32 * 1024 * 1024

/** Волна звука: для файла с диска — нативно и без ограничения размера, иначе — декодированием в окне. */
async function peaksFor(id: string, src: Source, url: string) {
  if (mediaById(id)?.url !== url) return
  const path = useEditor.getState().media.find((m) => m.id === id)?.path
  if (path) {
    const { invoke } = await import('@tauri-apps/api/core')
    const raw = await invoke<ArrayBuffer>('jc_peaks', { path, rate: PEAKS_RATE }).catch(() => null)
    if (raw && raw.byteLength >= 4) return patchMedia(id, { peaks: new Float32Array(raw), peaksRate: PEAKS_RATE }, url)
  }
  const item=mediaById(id)
  if(!item||item.url!==url)return
  const stream=await streamPeaks(item)
  if(stream)return patchMedia(id,{peaks:stream,peaksRate:PEAKS_RATE},url)
  if(mediaById(id)?.url!==url)return
  const p = await computePeaks(src)
  if (p) patchMedia(id, { peaks: p.peaks, peaksRate: PEAKS_RATE }, url)
}

async function streamPeaks(item:MediaItem){
  if(!item.url || !Number.isFinite(item.duration)||item.duration<=0)return null
  try{
    const {ALL_FORMATS,Input,AudioBufferSink}=await import('mediabunny')
    const {mediaUrl,diskSource}=await import('./mediaSource')
    const source=item.path&&item.size>0?diskSource(item.path,item.size):mediaUrl(item.url)
    const input=new Input({source,formats:ALL_FORMATS})
    try{
      const track=await input.getPrimaryAudioTrack()
      if(!track)return null
      const count=Math.ceil(item.duration*PEAKS_RATE)
      if(!Number.isSafeInteger(count)||count>32*1024*1024)return null
      const peaks=new Float32Array(count)
      let read=false
      for await(const {buffer,timestamp} of new AudioBufferSink(track).buffers()){
        if(mediaById(item.id)?.url!==item.url)return null
        const base=timestamp*PEAKS_RATE,step=PEAKS_RATE/buffer.sampleRate
        for(let c=0;c<buffer.numberOfChannels;c++){
          const samples=buffer.getChannelData(c)
          for(let i=0;i<samples.length;i++){
            const bin=Math.floor(base+i*step)
            const a=Math.abs(samples[i])
            if(a>peaks[bin])peaks[bin]=a
          }
        }
        read=true
      }
      return read?peaks:null
    }finally{input.dispose()}
  }catch{return null}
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
    const cleanup = () => {
      clearTimeout(timer)
      el.removeEventListener(ev, ready)
      el.removeEventListener('error', failed)
    }
    const ready = () => {
      cleanup()
      resolve()
    }
    const failed = () => {
      cleanup()
      reject(new Error('media error'))
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('timeout'))
    }, timeout)
    el.addEventListener(ev, ready)
    el.addEventListener('error', failed)
  })
}

/** Метаданные видео: длительность и размер кадра (быстро — только заголовок файла). */
async function probeVideoMeta(id: string, url: string) {
  const v = document.createElement('video')
  v.muted = true
  v.preload = 'metadata'
  v.src = url
  try {
    await once(v, 'loadedmetadata')
    if (!Number.isFinite(v.duration) || v.duration <= 0) throw new Error('не удалось определить длительность видео')
    patchMedia(id, { duration: v.duration, width: v.videoWidth, height: v.videoHeight, hasVideo: v.videoWidth > 0 }, url)
  } finally {
    v.removeAttribute('src')
    v.load()
  }
}

/** Миниатюры видео в фоне: примерно одна на 2 секунды, не больше 40. */
async function probeVideoThumbs(id: string, url: string) {
  const m = useEditor.getState().media.find((x) => x.id === id)
  if (!m || m.url !== url || !m.width) return
  if(m.path){
    const frames=await nativeThumbs(m.path,overviewTimes(m.duration))
    if(mediaById(id)?.url!==url)return
    if(frames.length){
      patchMedia(id,{thumbs:frames},url)
      return
    }
  }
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
      if (mediaById(id)?.url !== url) return
      const t = Math.min(m.duration - 0.05, (i / count) * m.duration + 0.01)
      v.currentTime = Math.max(0, t)
      await once(v, 'seeked', 5000)
      ctx.drawImage(v, 0, 0, tw, th)
      thumbs.push({ t, src: canvas.toDataURL('image/jpeg', 0.7) })
      if (i === 0 || i % 5 === 4) patchMedia(id, { thumbs: [...thumbs] }, url)
    }
    patchMedia(id, { thumbs }, url)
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
  try {
    await once(a, 'loadedmetadata')
    const d = a.duration
    if (!Number.isFinite(d) || d <= 0) throw new Error('не удалось определить длительность звука')
    return d
  } finally {
    a.removeAttribute('src')
    a.load()
  }
}

/** Есть ли в видеофайле звуковая дорожка — по заголовку контейнера, без декодирования. */
async function videoHasAudio(url: string): Promise<boolean | null> {
  try {
    const { Input, ALL_FORMATS } = await import('mediabunny')
    const {mediaUrl}=await import('./mediaSource')
    const input = new Input({ source: mediaUrl(url), formats: ALL_FORMATS })
    try {
      return !!(await input.getPrimaryAudioTrack())
    } finally {
      input.dispose()
    }
  } catch {
    return null
  }
}

// Картинки с диска WebKit считает «чужими» и не даёт читать их пиксели (миниатюры, эффекты, рендер).
// Поэтому картинка загружается в память и используется локальная ссылка blob:.
const imageUrls = new Map<string, Promise<string>>()
useEditor.subscribe((s, prev) => {
  if (s.media === prev.media || !imageUrls.size) return
  for (const [id, promise] of imageUrls) {
    if (s.sessionId === prev.sessionId && mediaById(id)?.url === prev.media.find((m) => m.id === id)?.url) continue
    imageUrls.delete(id)
    void promise.then((url) => URL.revokeObjectURL(url)).catch(() => {})
  }
})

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
    p.catch(() => { if (imageUrls.get(mediaId) === p) imageUrls.delete(mediaId) })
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
  }, url)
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

async function statPaths(paths: string[]): Promise<(number | null)[]> {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<(number | null)[]>('stat_paths', { paths })
}

/** Импорт файлов с диска по путям — медиа переживает перезапуск и открытие проекта. */
export async function importPaths(paths: string[]): Promise<string[]> {
  const sessionId = useEditor.getState().sessionId
  paths = [...new Set(paths)]
  const sizes = await statPaths(paths)
  if (sessionId !== useEditor.getState().sessionId) return []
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
    if (existing?.status === 'ready') return
    if (existing?.status === 'loading') {
      jobs.push(waitMediaReady(id).then(() => {}))
      return
    }
    const url = convertFileSrc(path)
    if (existing) patchMedia(id, { url, path, size, status: 'loading', error: undefined })
    else useEditor.setState((st) => ({ media: [...st.media, newItem(id, name, kind, url, size, '', path)] }))
    jobs.push(analyze(id, { size, buffer: async () => (await fetch(url)).arrayBuffer() }, kind, url))
  })
  await Promise.all(jobs)
  if (sessionId !== useEditor.getState().sessionId) return []
  const failed = useEditor.getState().media.filter((m) => ids.includes(m.id) && m.status === 'error')
  if (failed.length || skipped.length) {
    const { toast } = await import('sonner')
    for (const msg of skipped) toast.error('Файл не добавлен', { description: msg })
    for (const m of failed) toast.error(`Не удалось добавить «${m.name}»`, { description: m.error ?? 'формат не поддерживается' })
  }
  return ids.filter((id) => mediaById(id)?.status === 'ready')
}

/** Подключить офлайн-медиа к файлу по пути (проверка наличия выполняется заранее). */
export async function relinkMedia(id: string, path: string) {
  const m = mediaById(id)
  const [size] = await statPaths([path])
  if (size === null || !m || mediaById(id) !== m) return false
  const url = convertFileSrc(path)
  patchMedia(id, { url, path, size, status: 'loading', error: undefined, thumbs: [], peaks: null,
    peaksRate: PEAKS_RATE, proxyState: undefined, proxyUrl: null, proxyProgress: undefined, hdr: undefined })
  await analyze(id, { size, buffer: async () => (await fetch(url)).arrayBuffer() }, m.kind, url)
  const current = mediaById(id)
  if (current?.url !== url) return false
  if (current.status === 'ready') return true
  patchMedia(id, { ...m, error: current.error }, url)
  return false
}

/** Проверить, какие файлы проекта есть на диске: найденные подключаются, возвращаются отсутствующие. */
export async function reconnectProjectMedia(): Promise<string[]> {
  const sessionId = useEditor.getState().sessionId
  const offline = useEditor.getState().media.filter((m) => m.status === 'offline' && m.path)
  if (!offline.length) return useEditor.getState().media.filter((m) => m.status === 'offline').map((m) => m.id)
  const sizes = await statPaths(offline.map((m) => m.path!))
  if (useEditor.getState().sessionId !== sessionId) return []
  const missing: string[] = []
  await Promise.all(
    offline.map(async (m, i) => {
      if (sizes[i] === null || !(await relinkMedia(m.id, m.path!))) missing.push(m.id)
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
      patchMedia(id, { duration, hasAudio: true, hasVideo: false, status: 'ready' }, url)
      enqueue(() => peaksFor(id, src, url))
      return
    }
    await probeVideoMeta(id, url)
    const hasAudio = (await videoHasAudio(url)) ?? true
    patchMedia(id, { hasAudio, status: 'ready' }, url)
    if (hasAudio) enqueue(() => peaksFor(id, src, url))
    enqueue(() => probeVideoThumbs(id, url))
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    patchMedia(id, { status: 'error', error }, url)
    void import('@/lib/log').then(({ log }) => log('import: ошибка', { url, kind, error }))
  }
}

export function removeMedia(id: string) {
  const m = mediaById(id)
  if (!m || removeProjectMedia([id])) return
  void import('sonner').then(({ toast }) => toast.info(m.status === 'loading'
    ? 'Дождитесь окончания импорта'
    : `«${m.name}» используется в проекте. Сначала уберите его из монтажа или Shorts.`))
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
  const sessionId = useEditor.getState().sessionId
  const media = files.filter((f) => detectKind(f))
  if (!media.length) return []
  const { invoke } = await import('@tauri-apps/api/core')
  const found: (string | null)[] = await invoke<(string | null)[]>("locate_files", { items: media.map((f) => ({ name: f.name, size: f.size })) }).catch(
    () => media.map(() => null),
  )
  if (useEditor.getState().sessionId !== sessionId) return []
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
