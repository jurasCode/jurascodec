// Автообновление (Tauri updater + подпись minisign).
import { invoke } from '@tauri-apps/api/core'
import { getSetting, setSetting } from '@/lib/settings'

export interface UpdateInfo {
  version: string
  current: string
  notes: string | null
  date: string | null
}

/** Адрес манифеста по умолчанию — последний релиз на GitHub. Для локальных тестов: http://localhost:8787/latest.json */
export const DEFAULT_UPDATE_URL = 'https://github.com/jurasCode/jurascodec/releases/latest/download/latest.json'

// адрес тестового сервера, который сохранялся в ранних сборках, — сбрасываем на GitHub
const LEGACY_URLS = ['http://localhost:8787/latest.json']

export function getUpdateUrl() {
  const saved = getSetting('updateUrl')
  if (!saved || LEGACY_URLS.includes(saved)) return DEFAULT_UPDATE_URL
  return saved
}

/** Сохраняется только адрес, отличный от стандартного. */
export function setUpdateUrl(u: string) {
  const v = u.trim()
  setSetting('updateUrl', !v || v === DEFAULT_UPDATE_URL ? null : v)
}
export const getAutoCheck = () => getSetting('autoUpdate')
export const setAutoCheck = (v: boolean) => setSetting('autoUpdate', v)

export async function appVersion(): Promise<string> {
  return invoke<string>('app_version')
}

export async function checkForUpdate(url = getUpdateUrl()): Promise<UpdateInfo | null> {
  return invoke<UpdateInfo | null>('check_update', { url })
}

/** Скачать и установить; onProgress(доля 0..1 или NaN, скачано байт). */
export async function installUpdate(onProgress: (p: number, bytes: number) => void) {
  const { listen } = await import('@tauri-apps/api/event')
  const un = await listen<{ downloaded: number; total: number | null }>('update-progress', (e) =>
    onProgress(e.payload.total ? e.payload.downloaded / e.payload.total : NaN, e.payload.downloaded),
  )
  try {
    await invoke('install_update')
  } finally {
    un()
  }
}

export const restartApp = () => invoke('restart_app')

/** Тихая проверка при запуске: уведомление с кнопкой, если есть новая версия. */
export async function autoCheckUpdates() {
  if (!getAutoCheck()) return
  try {
    const info = await checkForUpdate()
    if (!info) return
    const [{ toast }, { useEditor }] = await Promise.all([import('sonner'), import('@/store/editor')])
    useEditor.setState({ updateFound: info })
    toast(`Доступна версия ${info.version}`, {
      description: 'Новая версия JurasCodec готова к установке.',
      duration: 15000,
      action: { label: 'Обновить', onClick: () => useEditor.setState({ updateOpen: true }) },
    })
  } catch {
    /* нет сети или сервер недоступен — молча пропускаем */
  }
}
