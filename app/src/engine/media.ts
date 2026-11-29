import { uid, useEditor } from '@/store/editor'
import type { MediaItem, MediaKind } from '@/store/types'

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|ogv|avi|mts|m2ts|3gp|hevc)$/i
const AUDIO_EXT = /\.(mp3|wav|aac|m4a|flac|ogg|opus|aif|aiff|caf|wma)$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|heic|heif|bmp|svg|tiff?)$/i

export function detectKind(f: File): MediaKind | null {
  if (f.type.startsWith('video/') || VIDEO_EXT.test(f.name)) return 'video'
  if (f.type.startsWith('audio/') || AUDIO_EXT.test(f.name)) return 'audio'
  if (f.type.startsWith('image/') || IMAGE_EXT.test(f.name)) return 'image'
  return null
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

async function computePeaks(file: File): Promise<{ peaks: Float32Array; duration: number } | null> {
  if (file.size > MAX_DECODE_BYTES) return null
  try {
    const buf = await decoder().decodeAudioData(await file.arrayBuffer())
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

/** Импорт файлов в «Медиа проекта». Офлайн-медиа с тем же именем и размером переподключаются. */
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
    if (existing) {
      patchMedia(id, { url, status: 'loading' })
    } else {
      const item: MediaItem = {
        id,
        name: file.name,
        kind,
        url,
        size: file.size,
        mime: file.type,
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
      useEditor.setState((s) => ({ media: [...s.media, item] }))
    }
    jobs.push(analyze(id, file, kind, url))
  }
  await Promise.all(jobs)
  return ids
}

async function analyze(id: string, file: File, kind: MediaKind, url: string) {
  try {
    if (kind === 'image') return await probeImage(id, url)
    const peaksJob = computePeaks(file)
    if (kind === 'video') await probeVideo(id, url)
    const p = await peaksJob
    if (kind === 'audio') {
      if (!p) throw new Error('decode failed')
      patchMedia(id, { duration: p.duration, peaks: p.peaks, hasAudio: true, hasVideo: false, status: 'ready' })
    } else {
      // нет декодируемой аудиодорожки → видео без звука (для очень больших файлов считаем, что звук есть)
      const hasAudio = p !== null || file.size > MAX_DECODE_BYTES
      patchMedia(id, { peaks: p?.peaks ?? null, hasAudio, status: 'ready' })
    }
  } catch {
    patchMedia(id, { status: 'error' })
  }
}

export function removeMedia(id: string) {
  const s = useEditor.getState()
  const m = s.media.find((x) => x.id === id)
  if (m?.url) URL.revokeObjectURL(m.url)
  useEditor.setState({ media: s.media.filter((x) => x.id !== id) })
}

/** Открыть системный диалог выбора файлов. */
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
