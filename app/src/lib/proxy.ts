// Прокси — лёгкие копии видео (960×540) для плавного превью тяжёлого материала (4K, высокий битрейт).
// Создаются в фоне по одному, хранятся в папке программы и переиспользуются между проектами.
// Рендер всегда идёт из оригинала.

import { toast } from 'sonner'
import { getSetting } from '@/lib/settings'
import { useEditor } from '@/store/editor'
import type { MediaItem } from '@/store/types'

const patch = (id: string, p: Partial<MediaItem>) =>
  useEditor.setState((s) => ({ media: s.media.map((m) => (m.id === id ? { ...m, ...p } : m)) }))

/** Нужен ли прокси автоматически: видео больше 1080p (или все видео в режиме «всегда»). */
export function wantsProxy(m: MediaItem, mode = getSetting('proxyMode')) {
  if (m.kind !== 'video' || !m.path || m.status !== 'ready' || mode === 'never') return false
  // HDR: превью по SDR-прокси совпадает с готовым роликом (окно показывает HDR ярче, рендер переводит в SDR)
  return mode === 'always' || !!m.hdr || m.width * m.height > 1920 * 1088
}

const queue: string[] = []
let busy = false

async function run() {
  if (busy) return
  busy = true
  const { invoke, convertFileSrc } = await import('@tauri-apps/api/core')
  while (queue.length) {
    const id = queue.shift()!
    const m = useEditor.getState().media.find((x) => x.id === id)
    if (!m?.path) continue
    patch(id, { proxyState: 'making', proxyProgress: 0 })
    try {
      const path = await invoke<string>('make_proxy', { src: m.path })
      patch(id, { proxyState: 'ready', proxyUrl: convertFileSrc(path), proxyProgress: 1 })
    } catch (e) {
      patch(id, { proxyState: 'error', proxyProgress: 0 })
      toast.error(`Прокси для «${m.name}» не создан`, { description: String(e) })
    }
  }
  busy = false
}

/** Поставить создание прокси в очередь. */
export function makeProxy(id: string) {
  const m = useEditor.getState().media.find((x) => x.id === id)
  if (!m || m.kind !== 'video' || !m.path || m.proxyState === 'ready' || m.proxyState === 'making' || m.proxyState === 'queued') return
  queue.push(id)
  patch(id, { proxyState: 'queued' })
  void run()
}

/** Удалить прокси из превью этого медиа (файл остаётся в кэше и подхватится снова). */
export function dropProxy(id: string) {
  patch(id, { proxyUrl: null, proxyState: 'none', proxyProgress: undefined })
}

const checking = new Set<string>()

/** Следить за медиа: готовые прокси подключать сразу, для тяжёлого видео — создавать в фоне. */
export function startProxies() {
  void import('@tauri-apps/api/event').then(({ listen }) =>
    listen<{ src: string; p: number }>('proxy-progress', (ev) => {
      const m = useEditor.getState().media.find((x) => x.path === ev.payload.src && x.proxyState === 'making')
      if (m) patch(m.id, { proxyProgress: ev.payload.p })
    }),
  )
  const scan = async (media: MediaItem[]) => {
    for (const m of media) {
      if (m.kind !== 'video' || !m.path || m.status !== 'ready' || m.proxyState) continue
      if (checking.has(m.id)) continue
      checking.add(m.id)
      const { invoke, convertFileSrc } = await import('@tauri-apps/api/core')
      const existing = await invoke<string | null>('proxy_existing', { src: m.path }).catch(() => null)
      // HDR узнаём у кодировщика — для таких клипов прокси нужен всегда
      const pr = await invoke<[number, number, boolean, number[], boolean]>('jc_probe', { path: m.path }).catch(() => null)
      if (pr?.[4]) {
        patch(m.id, { hdr: true })
        m.hdr = true
      }
      checking.delete(m.id)
      if (existing) patch(m.id, { proxyState: 'ready', proxyUrl: convertFileSrc(existing), proxyProgress: 1 })
      else if (wantsProxy(m)) makeProxy(m.id)
      else patch(m.id, { proxyState: 'none' })
    }
  }
  useEditor.subscribe((s, p) => {
    if (s.media !== p.media) void scan(s.media)
  })
  void scan(useEditor.getState().media)
}

/** Удалить все файлы прокси с диска; у медиа проекта превью вернётся к оригиналам. */
export async function clearProxyCache() {
  const { invoke } = await import('@tauri-apps/api/core')
  try {
    const bytes = await invoke<number>('clear_proxy_cache')
    useEditor.setState((s) => ({ media: s.media.map((m) => (m.proxyUrl ? { ...m, proxyUrl: null, proxyState: 'none' } : m)) }))
    toast.success(`Кэш прокси очищен: освобождено ${(bytes / 1048576).toFixed(0)} МБ`)
  } catch (e) {
    toast.error(`Кэш прокси: ${String(e)}`)
  }
}
