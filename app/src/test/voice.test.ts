import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { importPaths } from '@/engine/media'
import { player } from '@/engine/player'
import { startRecording, stopRecording, useVoice } from '@/lib/voice'
import { newProject, useEditor } from '@/store/editor'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => vi.fn() }))
vi.mock('@/engine/media', () => ({ importPaths: vi.fn(async () => []) }))
vi.mock('@/engine/player', () => ({
  player: {
    prepareRecording: async () => useEditor.setState({ playing: false }),
    playRecording: vi.fn(() => useEditor.setState({ playing: true })),
    stop: () => useEditor.setState({ playing: false }),
  },
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))

describe('запись голоса без подключения микрофона', () => {
  const io = vi.mocked(invoke)
  beforeEach(() => {
    vi.clearAllMocks()
    io.mockImplementation(async (cmd) => cmd === 'jc_record_start' ? '/voice.wav' : 3)
    newProject()
  })

  it('при отказе в доступе не создаётся пустая дорожка', async () => {
    const doc = useEditor.getState().doc
    io.mockRejectedValueOnce(new Error('нет доступа к микрофону'))
    await startRecording()
    expect(useEditor.getState().doc).toBe(doc)
    expect(useVoice.getState().rec).toBe(false)
  })

  it('двойное нажатие не запускает два процесса и не вставляет дубль', async () => {
    useEditor.setState({ playing: true, cursor: 4, playOrigin: 1 })
    await Promise.all([startRecording(), startRecording()])
    expect(player.playRecording).toHaveBeenCalledWith(4)
    expect(useVoice.getState().rec).toBe(true)
    await Promise.all([stopRecording(), stopRecording()])
    expect(io.mock.calls.map(([cmd]) => cmd)).toEqual(['jc_record_start', 'jc_record_stop'])
    expect(importPaths).toHaveBeenCalledExactlyOnceWith(['/voice.wav'])
    expect(useVoice.getState().rec).toBe(false)
  })

  it('закрытие проекта останавливает микрофон и не добавляет запись в другой проект', async () => {
    await startRecording()
    newProject()
    await vi.waitFor(() => expect(useVoice.getState().rec).toBe(false))
    expect(io).toHaveBeenLastCalledWith('jc_record_stop')
    expect(importPaths).not.toHaveBeenCalled()
  })
})
