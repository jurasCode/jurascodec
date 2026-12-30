import { beforeEach, describe, expect, it, vi } from 'vitest'
import { exportSrt, parseSrt } from '@/lib/exchange'
import { newProject, nestSelected, placeSubtitles, useEditor } from '@/store/editor'
import { saveBlob } from '@/lib/saveFile'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/saveFile', () => ({ saveBlob: vi.fn() }))
vi.mock('@/engine/player', () => ({ player: {} }))

const line = { start: 2, end: 4, text: 'тест' }
beforeEach(() => {
  vi.clearAllMocks()
  newProject({ fps: 30 })
})

describe('обмен субтитрами', () => {
  it('сохраняет границы строк с одиночным CR', () => {
    expect(parseSrt('1\r00:00:02,000 --> 00:00:04,000\rтест\r')).toEqual([line])
  })
  it('отбрасывает некорректное время', () => {
    expect(parseSrt('1\n00:99:02,000 --> 00:99:04,000\nтест')).toEqual([])
  })
  it('сохраняет знаки сравнения внутри текста', () => {
    expect(parseSrt('1\n00:00:02,000 --> 00:00:04,000\n2 < 3 и 4 > 1')[0].text).toBe('2 < 3 и 4 > 1')
  })
  it('учитывает титры во вложенном монтаже', async () => {
    placeSubtitles([line])
    useEditor.setState(s => ({ selectedIds: s.doc.events.map(e => e.id) }))
    expect(nestSelected()).toBeTruthy()
    await exportSrt()
    const out = vi.mocked(saveBlob).mock.calls[0]?.[0]
    expect(out).toBeDefined()
    expect(parseSrt(await out.text())).toEqual([line])
  })
  it('исключает отключённую дорожку', async () => {
    placeSubtitles([line])
    useEditor.setState(s => ({ doc: { ...s.doc, tracks: s.doc.tracks.map(t => ({ ...t, mute: true })) } }))
    await exportSrt()
    expect(saveBlob).not.toHaveBeenCalled()
  })
})
