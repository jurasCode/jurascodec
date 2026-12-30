import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { askSaveChanges, markClean, startDirtyTracking } from '@/lib/dirty'
import { autosaveInfo, loadAutosave, openProjectPath, restoreAutosave, saveProject, startAutosave } from '@/lib/projectFile'
import { readAppFile, writeAppFile } from '@/lib/settings'
import { save } from '@tauri-apps/plugin-dialog'
import { newProject, serialize, useEditor } from '@/store/editor'
import { writeRender } from '@/lib/saveFile'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ setTitle: async () => {} }) }))
vi.mock('@/lib/settings', () => ({ getSetting: () => [], setSetting: vi.fn(), readAppFile: vi.fn(), writeAppFile: vi.fn(async () => {}) }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))
vi.mock('@/lib/updates', () => ({ appVersion: async () => '1.0' }))
vi.mock('@/engine/media', () => ({ reconnectProjectMedia: async () => [] }))
vi.mock('@/lib/curves', () => ({ missingLuts: async () => [] }))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const state = useEditor.getState
const io = vi.mocked(invoke)

describe('запись проектов и рендера', () => {
  beforeAll(() => startDirtyTracking())
  beforeEach(() => {
    io.mockReset().mockResolvedValue(undefined)
    newProject()
    useEditor.setState({ projectPath: '/test.jcproj', notes: 'До сохранения' })
    markClean()
  })

  it('правки во время записи не помечаются сохранёнными', async () => {
    io.mockImplementationOnce(async () => useEditor.setState({ notes: 'После', masterMute: true }))
    expect(await saveProject()).toBe(true)
    const data = io.mock.calls[1][1] as Uint8Array
    expect(JSON.parse(new TextDecoder().decode(data))).toMatchObject({ notes: 'До сохранения', masterMute: false })
    expect(state().dirty).toBe(true)
    expect(await saveProject()).toBe(true)
    expect(state().dirty).toBe(false)
  })

  it('одновременные сохранения выполняются последовательно вместе с резервными копиями', async () => {
    await Promise.all([saveProject(), saveProject()])
    expect(io.mock.calls.map(([cmd]) => cmd)).toEqual(['rotate_backups', 'save_file', 'rotate_backups', 'save_file'])
  })

  it('завершение записи старого проекта не меняет путь и состояние нового', async () => {
    io.mockImplementationOnce(async () => {
      newProject()
      useEditor.setState({ notes: 'Новый проект' })
    })
    expect(await saveProject()).toBe(false)
    expect(state()).toMatchObject({ projectPath: null, dirty: true, notes: 'Новый проект' })
  })

  it('восстановление черновика сохраняет отметку о несохранённых изменениях', async () => {
    vi.mocked(readAppFile).mockResolvedValueOnce(JSON.stringify(serialize()))
    await loadAutosave()
    expect(await restoreAutosave()).toBe(true)
    expect(state().dirty).toBe(true)
    useEditor.setState({ masterLevel: 0.7 })
    expect(state().dirty).toBe(true)
  })

  it('поздно прочитанный файл не подменяет вновь созданный проект', async () => {
    const old = JSON.stringify(serialize())
    io.mockImplementationOnce(async () => {
      newProject({ name: 'Другой' })
      return old
    })
    expect(await openProjectPath('/old.jcproj', { confirmed: true })).toBe(false)
    expect(state().project.name).toBe('Другой')
  })

  it('отмена записи удаляет только временный файл', async () => {
    const ctl = new AbortController()
    const render = vi.fn(async (_temp: string) => ctl.abort())
    await expect(writeRender('/clip.mp4', render, ctl.signal)).rejects.toMatchObject({ name: 'AbortError' })
    const tmp = render.mock.calls[0][0]
    expect(tmp).toMatch(/^\/\.jc-render-.*\.mp4$/)
    expect(io.mock.calls).toEqual([['remove_render_file', { path: tmp }]])
  })

  it('экспорт не перезаписывает исходный файл проекта', async () => {
    const render = vi.fn()
    await expect(writeRender('/test.jcproj', render)).rejects.toThrow('используется')
    expect(render).not.toHaveBeenCalled()
  })

  it('ошибка «Сохранить как» не переименовывает открытый проект', async () => {
    const project = state().project
    vi.mocked(save).mockResolvedValueOnce('/другое имя.jcproj')
    io.mockRejectedValueOnce(new Error('место на диске закончилось'))
    expect(await saveProject(true)).toBe(false)
    expect(state().project).toEqual(project)
    expect(state().projectPath).toBe('/test.jcproj')
    expect(state().dirty).toBe(false)
  })

  it('черновик с заметками без клипов доступен для восстановления', async () => {
    useEditor.setState({ notes: 'Заметка' })
    vi.mocked(readAppFile).mockResolvedValueOnce(JSON.stringify(serialize()))
    await loadAutosave()
    expect(autosaveInfo()?.events).toBe(0)
  })

  it('второе действие при открытом вопросе о сохранении отменяется, первый ответ сохраняется', async () => {
    const first = askSaveChanges('открыть проект')
    const prompt = state().savePrompt!
    const other = askSaveChanges('закрыть программу')
    const kept = state().savePrompt === prompt
    prompt.resolve('save')
    state().savePrompt!.resolve('cancel')
    useEditor.setState({ savePrompt: null })
    expect(kept).toBe(true)
    expect(await first).toBe('save')
    expect(await other).toBe('cancel')
  })

  it('делает контрольный снимок даже при непрерывных правках, затем сохраняет последнюю версию',async()=>{
    vi.useFakeTimers()
    vi.stubGlobal('window',globalThis)
    vi.mocked(writeAppFile).mockClear()
    const stop=startAutosave()
    try {
      for(let i=0;i<34;i++){
        useEditor.setState({startOpen:false,notes:'Правка '+i})
        await vi.advanceTimersByTimeAsync(1000)
      }
      expect(writeAppFile).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(1600)
      expect(JSON.parse(vi.mocked(writeAppFile).mock.calls.at(-1)![1]).notes).toBe('Правка 33')
    } finally {stop();vi.useRealTimers();vi.unstubAllGlobals();vi.mocked(writeAppFile).mockClear()}
  })

  it('таймер старого проекта не перезаписывает черновик чистым новым проектом', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const stop = startAutosave()
    try {
      useEditor.setState({ startOpen: false, notes: 'Правка' })
      newProject()
      markClean()
      await vi.advanceTimersByTimeAsync(2000)
      expect(writeAppFile).not.toHaveBeenCalled()
      useEditor.setState({ notes: 'Без клипов' })
      await vi.advanceTimersByTimeAsync(2000)
      expect(writeAppFile).toHaveBeenCalledOnce()
    } finally {
      stop?.()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})
