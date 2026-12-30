import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as E from '@/store/editor'
import { removeMedia } from '@/engine/media'
import { exportJurasCodec, exportProject, mixAudioWindows } from '@/engine/export'
import type { MediaItem } from '@/store/types'
import { invoke } from '@tauri-apps/api/core'
import { autoSubtitlesSelected } from '@/lib/subtitles'
import { makeProxy } from '@/lib/proxy'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() } }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), convertFileSrc: (path: string) => 'asset://' + path }))
vi.mock('@/engine/player', () => ({ player: {} }))

const { useEditor } = E
const state = useEditor.getState
const file: MediaItem = {
  id: 'm', name: 'test.mov', path: '/test.mov', kind: 'video', size: 1024, mime: 'video/mp4',
  duration: 8, width: 640, height: 480, hasVideo: true, hasAudio: true, url: 'asset://test.mov',
  status: 'ready', thumbs: [], peaks: null, peaksRate: 200,
}
const io = vi.mocked(invoke)
afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  E.newProject()
  useEditor.setState({ media: [{ ...file }], autoRipple: false })
  E.placeMedia(file.id, 0)
  io.mockReset().mockResolvedValue(undefined)
})

describe('источники и экспорт', () => {
  it('отмена правок вложенного монтажа возвращает удалённый источник', () => {
    const id = E.nestSelected()!
    E.enterNest(id)
    useEditor.setState(s => ({ selectedIds: s.doc.events.map(e => e.id) }))
    E.deleteSelection()
    removeMedia(file.id)
    expect(E.mediaById(file.id)).toBeUndefined()
    E.exitNest()
    E.undo()
    expect(E.mediaById(file.id)).toBeDefined()
    E.redo()
    expect(E.mediaById(file.id)).toBeUndefined()
  })
  it('файл, используемый в монтаже, нельзя случайно убрать из медиатеки', () => {
    removeMedia(file.id)
    expect(E.mediaById(file.id)).toBeDefined()
  })
  it('ссылка на исходник внутри сцены также защищена', () => {
    E.nestSelected()
    removeMedia(file.id)
    expect(E.mediaById(file.id)).toBeDefined()
  })
  it('удаление клипа и файла можно отменить и повторить по шагам', () => {
    E.deleteSelection()
    removeMedia(file.id)
    expect(E.mediaById(file.id)).toBeUndefined()
    E.undo()
    expect(E.mediaById(file.id)).toBeDefined()
    expect(state().doc.events).toHaveLength(0)
    E.undo()
    expect(state().doc.events).toHaveLength(2)
    E.redo()
    E.redo()
    expect(E.mediaById(file.id)).toBeUndefined()
  })
  for (const [label, render] of [['MP4', exportJurasCodec], ['WebM', exportProject]] as const) {
    it(label + ' останавливается до кодирования при отсутствующем источнике', async () => {
      vi.stubGlobal('document', { createElement: () => { throw new Error('Видеорендер начался до проверки исходника') } })
      useEditor.setState({ media: [{ ...file, url: null, status: 'offline' }] })
      await expect(render({
        preset: label === 'MP4' ? 'h264' : 'vp9', quality: 'medium', scale: 1, range: { start: 0, end: 5 },
        audio: true, signal: new AbortController().signal, onProgress: () => {},
      }, '/out.mp4')).rejects.toThrow('test.mov')
      expect(io.mock.calls.map(([cmd]) => cmd)).not.toContain('jc_enc_start')
    })
  }
  it('экспорт WAV не подменяет необработанный офлайн-клип тишиной', async () => {
    vi.stubGlobal('OfflineAudioContext', class { constructor() { throw new Error('Сведение началось до проверки исходника') } })
    useEditor.setState({ media: [{ ...file, url: null, status: 'offline' }] })
    await expect(mixAudioWindows(0, 3, 48000, new AbortController().signal, () => {})).rejects.toThrow('test.mov')
  })
})

describe('фоновая работа', () => {
  it('запоздавшая расшифровка не попадает в другой проект', async () => {
    io.mockImplementationOnce(async () => {
      E.newProject()
      return JSON.stringify({ words: [{ w: 'Слово', t: 0, d: 1 }], text: 'Слово' })
    })
    await autoSubtitlesSelected()
    expect(state().doc.events).toHaveLength(0)
  })
  it('автосубтитры не выходят за конец исходного клипа', async () => {
    io.mockResolvedValueOnce(JSON.stringify({ words: [{ w: 'Стоп', t: 7.5, d: 1 }], text: 'Стоп' }))
    await autoSubtitlesSelected()
    const sub = state().doc.events.find(e => e.gen)
    expect(sub).toBeDefined()
    expect(sub!.start + sub!.length).toBeLessThanOrEqual(8)
  })
  it('старая прокси-копия не прикрепляется к заменённому файлу', async () => {
    let finish!: (path: string) => void
    const waiting = new Promise<string>(resolve => { finish = resolve })
    io.mockReturnValueOnce(waiting)
    makeProxy(file.id)
    await vi.waitFor(() => expect(io).toHaveBeenCalledWith('make_proxy', { src: file.path }))
    useEditor.setState({ media: [{ ...file, path: '/other.mov', url: 'asset://other.mov' }] })
    finish('/old.mp4')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(E.mediaById(file.id)?.proxyUrl).toBeFalsy()
  })
})
