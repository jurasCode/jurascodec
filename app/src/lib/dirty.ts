// Несохранённые изменения: отметка в заголовке окна и вопрос «Сохранить?» перед закрытием.
import { getCurrentWindow } from '@tauri-apps/api/window'
import { rootDoc, useEditor, type EditorState } from '@/store/editor'

type Snap = Pick<EditorState, 'doc' | 'project' | 'notes' | 'masterLevel' | 'masterMute'> & { media: string }

let clean: Snap | null = null
const mediaKey = (s: EditorState) => s.media.map((m) => `${m.id}:${m.path ?? ''}`).join('|')
const snap = (s: EditorState): Snap => ({ doc: rootDoc(s), masterLevel: s.masterLevel, masterMute: s.masterMute, project: s.project, notes: s.notes, media: mediaKey(s) })

/** Текущее состояние проекта — «сохранённое» (после создания, открытия, сохранения). */
export function markClean(saved = useEditor.getState()) {
  clean = snap(saved)
  useEditor.setState({ dirty: isDirty(useEditor.getState()) })
}

/** Восстановленное автосохранение ещё не записано в файл проекта. */
export function markRecovered() {
  clean = null
  useEditor.setState({ dirty: true })
}

function isDirty(s: EditorState) {
  if (!clean) return s.dirty
  return rootDoc(s) !== clean.doc || s.masterLevel !== clean.masterLevel || s.masterMute !== clean.masterMute || s.project !== clean.project || s.notes !== clean.notes || mediaKey(s) !== clean.media
}

function updateTitle(s: EditorState) {
  const name = s.project.name || 'Без названия'
  void getCurrentWindow()
    .setTitle(`${s.dirty ? '● ' : ''}${name} — JurasCodec`)
    .catch(() => {})
}

export function startDirtyTracking() {
  useEditor.subscribe((s, prev) => {
    if (s.masterLevel !== prev.masterLevel || s.masterMute !== prev.masterMute || s.doc !== prev.doc || s.project !== prev.project || s.notes !== prev.notes || s.media !== prev.media) {
      const d = isDirty(s)
      if (d !== s.dirty) useEditor.setState({ dirty: d })
    }
    if (s.dirty !== prev.dirty || s.project.name !== prev.project.name) updateTitle(useEditor.getState())
  })
  updateTitle(useEditor.getState())
}

// ---------------------------------------------------------------- вопрос «Сохранить изменения?»

export type SaveAnswer = 'save' | 'discard' | 'cancel'

/** Показать окно «Сохранить изменения?» и дождаться ответа. */
export function askSaveChanges(action: string): Promise<SaveAnswer> {
  return new Promise((resolve) => useEditor.setState({ savePrompt: { action, resolve } }))
}

/**
 * Перед действием, которое закроет текущий проект: если есть несохранённые изменения — спросить.
 * Возвращает true, если можно продолжать.
 */
export async function confirmDiscard(action: string): Promise<boolean> {
  const s = useEditor.getState()
  if (!s.dirty || s.startOpen) return true
  const answer = await askSaveChanges(action)
  if (answer === 'cancel') return false
  if (answer === 'discard') return true
  const { saveProject } = await import('@/lib/projectFile')
  return (await saveProject()) && !useEditor.getState().dirty
}

/** Закрытие окна и ⌘Q: выход только после ответа на вопрос о сохранении. */
export async function connectQuitGuard() {
  const [{ invoke }, { listen }] = await Promise.all([import('@tauri-apps/api/core'), import('@tauri-apps/api/event')])
  const quit = async () => {
    if (await confirmDiscard('закрыть программу')) await invoke('quit_app')
  }
  await getCurrentWindow().onCloseRequested((e) => {
    e.preventDefault()
    void quit()
  })
  await listen('quit-requested', () => void quit())
}
