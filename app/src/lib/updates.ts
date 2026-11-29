// Автообновление настольной версии (Tauri updater + подпись minisign).
import { isTauri } from '@/lib/native'

export interface UpdateInfo {
  version: string
  current: string
  notes: string | null
  date: string | null
}

const URL_KEY = 'jurascodec.updateUrl'
const AUTO_KEY = 'jurascodec.autoUpdate'

/** Адрес манифеста по умолчанию — последний релиз на GitHub. Для локальных тестов: http://localhost:8787/latest.json */
export const DEFAULT_UPDATE_URL = 'https://github.com/jurasCode/jurascodec/releases/latest/download/latest.json'

export const getUpdateUrl = () => localStorage.getItem(URL_KEY) || DEFAULT_UPDATE_URL
export const setUpdateUrl = (u: string) => localStorage.setItem(URL_KEY, u.trim())
export const getAutoCheck = () => localStorage.getItem(AUTO_KEY) !== '0'
export const setAutoCheck = (v: boolean) => localStorage.setItem(AUTO_KEY, v ? '1' : '0')

async function invoke<T>(cmd: string, args?: Record<string, unknown>) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(cmd, args)
}

export async function appVersion(): Promise<string> {
  if (!isTauri) return '0.1.0 (веб)'
  return invoke<string>('app_version')
}

export async function checkForUpdate(url = getUpdateUrl()): Promise<UpdateInfo | null> {
  if (!isTauri) throw new Error('Обновления доступны только в настольной версии')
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
  if (!isTauri || !getAutoCheck()) return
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
