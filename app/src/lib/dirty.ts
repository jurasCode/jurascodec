// Несохранённые изменения: отметка в заголовке окна и вопрос «Сохранить?» перед закрытием.
import { getCurrentWindow } from '@tauri-apps/api/window'
import { rootDoc, useEditor, type EditorState } from '@/store/editor'

type Snap = Pick<EditorState, 'doc' | 'project' | 'notes'> & { media: string }

let clean: Snap | null = null
const mediaKey = (s: EditorState) => s.media.map((m) => `${m.id}:${m.path ?? ''}`).join('|')
const snap = (s: EditorState): Snap => ({ doc: rootDoc(), project: s.project, notes: s.notes, media: mediaKey(s) })

/** Текущее состояние проекта — «сохранённое» (после создания, открытия, сохранения). */
export function markClean() {
  clean = snap(useEditor.getState())
  useEditor.setState({ dirty: false })
}

function isDirty(s: EditorState) {
  if (!clean) return false
  return rootDoc() !== clean.doc || s.project !== clean.project || s.notes !== clean.notes || mediaKey(s) !== clean.media
}

function updateTitle(s: EditorState) {
  const name = s.project.name || 'Без названия'
  void getCurrentWindow()
    .setTitle(`${s.dirty ? '● ' : ''}${name} — JurasCodec`)
    .catch(() => {})
}

export function startDirtyTracking() {
  useEditor.subscribe((s, prev) => {
    if (s.doc !== prev.doc || s.project !== prev.project || s.notes !== prev.notes || s.media !== prev.media) {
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
  return saveProject()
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
