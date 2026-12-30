import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { newShort, renderShort, transcribeShort, topVideoAt } from '@/lib/shorts'
import { autoProcess, cancelStudio, exportShorts, useStudio } from '@/lib/studio'
import { newProject, placeGenerator, useEditor } from '@/store/editor'
import type { MediaItem } from '@/store/types'
import { writeRender } from '@/lib/saveFile'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn() } }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@tauri-apps/api/path', () => ({ videoDir: async () => '/Movies' }))
vi.mock('@/lib/shorts', async (original) => ({
  ...await original<typeof import('@/lib/shorts')>(), renderShort: vi.fn(), transcribeShort: vi.fn(),
}))

const dir = '/Movies/JurasCodec/Shorts'
const one = { ...newShort(0, 3, 1), name: 'A/B' }
const two = { ...newShort(0, 3, 2), name: 'A:B' }
beforeEach(() => {
  vi.clearAllMocks()
  newProject()
  useEditor.setState(s => ({ doc: { ...s.doc, shorts: [one, two] } }))
  useStudio.setState({ busy: null })
  vi.mocked(invoke).mockImplementation(async (cmd, args) =>
    cmd === 'stat_paths' ? (args as { paths: string[] }).paths.map(p => p === dir + '/A_B.mp4' ? 0 : null) : undefined)
})

describe('обработка и экспорт роликов', () => {
  it('пакет не затирает ни предыдущую выгрузку, ни одноимённый ролик', async () => {
    const paths = await exportShorts([one, two])
    expect(paths).toEqual([dir + '/A_B (2).mp4', dir + '/A_B (3).mp4'])
  })
  it('быстрый повторный запуск не начинает второй экспорт', async () => {
    await Promise.allSettled([exportShorts([one]), exportShorts([two])])
    expect(renderShort).toHaveBeenCalledTimes(1)
  })
  it('смена проекта при выборе папки останавливает пакет', async () => {
    const run = exportShorts([one])
    newProject()
    await run
    expect(renderShort).not.toHaveBeenCalled()
  })
  it('отмена распознавания не добавляет поздно пришедшие субтитры', async () => {
    vi.mocked(transcribeShort).mockImplementationOnce(async () => {
      cancelStudio()
      return { phrases: [{ text: 'тест', start: 0, end: 1 }], text: 'тест' }
    })
    await autoProcess([one.id], { frame: false, subs: true })
    expect(useEditor.getState().doc.shorts![0].subs).toBeUndefined()
  })
  it('ошибку распознавания не считают успешной обработкой', async () => {
    vi.mocked(transcribeShort).mockRejectedValueOnce(new Error('нет звука'))
    expect(await autoProcess([one.id], { frame: false, subs: true })).toBe(0)
  })
  it('поиск лица пропускает приглушённый клип', () => {
    placeGenerator({ type: 'gradient', color: '#000000', color2: '#111111', text: '' }, 'Тест', 0)
    const { doc } = useEditor.getState()
    const base = { ...doc.events[0], mediaId: 'v', gen: null }
    useEditor.setState({ media: [{ id: 'v', path: '/test.mov', kind: 'video' } as MediaItem] })
    const hit = topVideoAt({ ...doc, events: [{ ...base, mute: true }, { ...base, id: 'visible' }] }, 0)
    expect(hit?.e.id).toBe('visible')
  })
  it('путь проекта защищён также при другом регистре и разложенных символах', async () => {
    useEditor.setState({ projectPath: '/Видеоряд/Мой.jcproj' })
    await expect(writeRender('/видеоряд/мой.jcproj'.normalize('NFD'), async () => 1)).rejects.toThrow('используется')
  })
})
