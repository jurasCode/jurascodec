// Настройки программы — файл settings.json в ~/Library/Application Support/app.jurascodec.editor.
// Загружаются один раз при запуске (loadSettings), дальше читаются синхронно и записываются в фоне.
import { invoke } from '@tauri-apps/api/core'

export interface RecentProject {
  path: string
  name: string
  width: number
  height: number
  fps: number
  modified: string
  events: number
}

export interface NewProjectPrefs {
  orientation: 'horizontal' | 'vertical' | 'square'
  res: number
  fps: number
}

export interface WorkspaceLayout {
  vertical?: Record<string,number>
  horizontal?: Record<string,number>
}

export interface Settings {
  shortcuts?: Record<string,string[]>
  layout?: WorkspaceLayout
  savedLayout?: WorkspaceLayout
  workspaces?: import('./workspace').SavedWorkspace[]
  recents: RecentProject[]
  newProject: NewProjectPrefs
  updateUrl: string | null
  autoUpdate: boolean
  /** автосохранение в файл проекта, минуты (0 — выключено) */
  fileAutosaveMinutes: number
  /** прокси: auto — для видео больше 1080p, always — для всех видео, never — только вручную */
  proxyMode: 'auto' | 'always' | 'never'
  /** эффекты превью на видеокарте (WebGL2) */
  gpuPreview: boolean
  /** свои пресеты цветокоррекции */
  gradePresets: { name: string; p: Record<string, number | string> }[]
  /** свои пресеты рендера */
  renderPresets: RenderPreset[]
  /** ключи приложений для публикации (client id Google / client key TikTok; секреты — только в accounts.json) */
  pubClients: { youtube?: string; tiktok?: string }
  /** ИИ для генерации рекламы в Студии Shorts (по умолчанию Gemini) */
  aiProvider?: 'gemini' | 'openai' | 'mac'
  /** голос Gemini для озвучки рекламы */
  geminiVoice?: string
  /** голос ChatGPT для озвучки рекламы */
  gptVoice?: string
}

export interface RenderPreset {
  name: string
  preset: string
  quality: string
  scale: string
  audio: boolean
}

const DEFAULTS: Settings = {
  recents: [],
  newProject: { orientation: 'horizontal', res: 1, fps: 30 },
  updateUrl: null,
  autoUpdate: true,
  fileAutosaveMinutes: 5,
  proxyMode: 'auto',
  gpuPreview: true,
  gradePresets: [],
  renderPresets: [],
  pubClients: {},
}

let data: Settings = structuredClone(DEFAULTS)
let timer = 0
let persisted=data
let writing:Promise<void> | null=null

export const readAppFile = (name: string) => invoke<string | null>('app_file_read', { name })
export const writeAppFile = (name: string, text: string) => invoke('app_file_write', { name, text })
export const removeAppFile = (name: string) => invoke('app_file_remove', { name })

export async function loadSettings() {
  try {
    const text = await readAppFile("settings.json")
    if (text) data = { ...structuredClone(DEFAULTS), ...(JSON.parse(text) as Partial<Settings>) }
    else migrateFromWebStorage()
    if(!timer)persisted=data
  } catch {
    /* повреждённый файл — работаем с настройками по умолчанию */
  }
}

export function getSetting<K extends keyof Settings>(key: K): Settings[K] {
  return data[key]
}

export function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  data = { ...data, [key]: value }
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer=0
    void flushSettings().catch(()=>void import('sonner').then(({toast})=>toast.error('Настройки не сохранены. Проверьте свободное место на диске.')))
  }, 300)
}

/** Последнее изменение должно пережить закрытие окна раньше срабатывания таймера. */
export async function flushSettings():Promise<void>{
  clearTimeout(timer)
  timer=0
  while(persisted!==data){
    if(!writing){
      const snapshot=data
      writing=writeAppFile('settings.json',JSON.stringify(snapshot,null,2))
        .then(()=>{persisted=snapshot})
        .finally(()=>{writing=null})
    }
    await writing
  }
}

/** Разовый перенос настроек версий 0.1–0.2, которые хранились в хранилище окна. */
function migrateFromWebStorage() {
  try {
    const ls = window.localStorage
    const recents = JSON.parse(ls.getItem('jurascodec.recents') ?? 'null') as RecentProject[] | null
    const prefs = JSON.parse(ls.getItem('jurascodec.newProjectPrefs') ?? 'null') as NewProjectPrefs | null
    const url = ls.getItem('jurascodec.updateUrl')
    if (recents) data.recents = recents
    if (prefs) data.newProject = { ...data.newProject, ...prefs }
    if (url && !url.includes('localhost')) data.updateUrl = url
    if (ls.getItem('jurascodec.autoUpdate') === '0') data.autoUpdate = false
    for (const k of ['jurascodec.recents', 'jurascodec.newProjectPrefs', 'jurascodec.updateUrl', 'jurascodec.autoUpdate', 'jurascodec.autosave'])
      ls.removeItem(k)
    void writeAppFile('settings.json', JSON.stringify(data, null, 2))
  } catch {
    /* переносить нечего */
  }
}
