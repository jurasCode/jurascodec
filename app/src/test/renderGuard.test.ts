import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { checkRenderInputs, renderEvents, renderGuard } from '@/engine/renderInputs'
import { newProject, placeMedia, useEditor, nestSelected, mediaById, undo, removeProjectMedia, usesMedia } from '@/store/editor'
import { batchPaths, writeRender } from '@/lib/saveFile'
import { newShort } from '@/lib/shorts'
import { installUpdate } from '@/lib/updates'
import type { MediaItem } from '@/store/types'

const unlisten = vi.fn()
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => unlisten }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))

const input: MediaItem = {
  id: 'm', name: 'A.mov', path: '/A.mov', kind: 'video', mime: 'video/mp4', duration: 5,
  size: 1024, width: 640, height: 480, hasVideo: true, hasAudio: true, url: 'asset://A.mov',
  status: 'ready', thumbs: [], peaks: null, peaksRate: 200,
}
const state = useEditor.getState
const io = vi.mocked(invoke)

beforeEach(() => {
  io.mockReset().mockResolvedValue(undefined)
  newProject()
  useEditor.setState({ media: [input], masterMute: false })
  placeMedia(input.id, 0)
})

describe('границы экспорта и восстановление', () => {
  it('сообщает об отсутствии таблицы LUT до создания выходного файла',async()=>{
    const d=state().doc
    const doc={...d,events:d.events.map(e=>({...e,fx:[{id:'color',type:'lut' as const,amount:1,params:{file:'/missing.cube'}}]}))}
    io.mockResolvedValueOnce(['available',null])
    await expect(renderGuard(doc,0,1,true,false)).rejects.toThrow('LUT · /missing.cube')
  })
  it('контролирует и файл LUT, включающийся на ключевом кадре',async()=>{
    const d=state().doc
    const doc={...d,events:d.events.map(e=>({...e,fx:[{id:'color',type:'lut' as const,amount:1,keys:[{t:2,amount:1,params:{file:'/later.cube'}}]}]}))}
    io.mockResolvedValueOnce(['available','original']).mockResolvedValueOnce(['available','replaced'])
    const verify=await renderGuard(doc,0,4,true,false)
    await expect(verify()).rejects.toThrow('/later.cube')
  })
  it('потерю диска после успешного импорта обнаруживает одним запросом для пары аудио и видео', async () => {
    io.mockResolvedValueOnce([null])
    await expect(checkRenderInputs(state().doc, 0, 5, true, true)).rejects.toThrow('A.mov')
    expect(io).toHaveBeenCalledExactlyOnceWith('stat_paths', { paths: ['/A.mov'] })
  })
  it('пустой файл и неверные границы не попадают в кодировщик', async () => {
    io.mockResolvedValueOnce([0])
    await expect(checkRenderInputs(state().doc, 0, 5, true, true)).rejects.toThrow('A.mov')
    await expect(checkRenderInputs(state().doc, 2, 2, true, true)).rejects.toThrow('границы')
    await expect(checkRenderInputs(state().doc, 0, NaN, true, true)).rejects.toThrow('границы')
  })
  it('отключённый клип или материал вне диапазона не мешают экспорту', async () => {
    const { doc } = state()
    await expect(checkRenderInputs(doc, 5, 6, true, true)).resolves.toEqual([])
    await expect(checkRenderInputs({ ...doc, events: doc.events.map(e => ({ ...e, mute: true })) }, 0, 1, true, true)).resolves.toEqual([])
    expect(io).not.toHaveBeenCalled()
  })
  it('Solo для видео не отключает звук, mute на шине исключает его', () => {
    const { doc } = state()
    const tracks = doc.tracks.map(t => t.kind === 'video' ? { ...t, solo: true } : { ...t, busId: 'aux' })
    const buses = [{ id: 'aux', name: 'музыка', level: 1, mute: true, color: '#000' }]
    expect(renderEvents({ ...doc, tracks }, 0, 5, true, true)).toHaveLength(2)
    expect(renderEvents({ ...doc, tracks, buses }, 0, 5, true, true).map(e => e.kind)).toEqual(['video'])
  })
  it('явное удаление офлайн-медиа из сцены и баннера можно отменить', () => {
    const banner = { title: '', subtitle: '', cta: '', paid: false, freeze: false, at: 0, dur: 1, voice: { text: 'тест', mediaId: 'm' } }
    useEditor.setState(s => ({ media: [{ ...input, status: 'offline' }], doc: { ...s.doc, shorts: [{ ...newShort(0, 3, 1), banner }] } }))
    nestSelected()
    expect(usesMedia('m', { ...state().doc, events: [] })).toBe(true)
    expect(removeProjectMedia(['m'], true)).toBe(true)
    expect(usesMedia('m')).toBe(false)
    undo()
    expect(mediaById('m')?.status).toBe('offline')
    expect(renderEvents(state().doc, 0, 5, true, true)).toHaveLength(2)
    expect(state().doc.shorts?.[0].banner?.voice?.mediaId).toBe('m')
  })
  it('при добавлении исходника в процессе рендера он остаётся защищён', async () => {
    const run = writeRender('/B.mov', async () => useEditor.setState({ media: [{ ...input, path: '/B.mov' }] }))
    await expect(run).rejects.toThrow('используется')
    expect(io.mock.calls.map(([cmd]) => cmd)).toEqual(['remove_render_file'])
  })
  it('пакет учитывает регистр, диакритику и готовые суффиксы', async () => {
    io.mockResolvedValueOnce([null, null, null])
    const paths = await batchPaths('/результат', ['Мой.mp4', 'мой (2).mp4', 'МОЙ.mp4'.normalize('NFD')], new AbortController().signal)
    expect(paths.map(p => p.normalize().toLowerCase())).toEqual(['/результат/мой.mp4', '/результат/мой (2).mp4', '/результат/мой (3).mp4'])
  })
  it('установка передаёт показанные версию и канал, при ошибке снимается подписка', async () => {
    io.mockRejectedValueOnce(new Error('канал изменился'))
    const url = 'https://example.org/latest.json'
    await expect(installUpdate('2.0.0', ' ' + url, vi.fn())).rejects.toThrow('канал изменился')
    expect(io).toHaveBeenCalledExactlyOnceWith('install_update', { version: '2.0.0', url })
    expect(unlisten).toHaveBeenCalledOnce()
  })
})

describe('целостность исходника во время кодирования',()=>{
  it('замена с тем же размером не проходит проверку перед записью',async()=>{
    io.mockResolvedValueOnce(['one']).mockResolvedValueOnce(['two'])
    const verify=await renderGuard(state().doc,0,3,true,true)
    await expect(verify()).rejects.toThrow('A.mov')
    expect(io).toHaveBeenLastCalledWith('source_versions',{paths:['/A.mov']})
  })
  it('если файл исчез, результат нельзя публиковать',async()=>{
    io.mockResolvedValueOnce(['one']).mockResolvedValueOnce([null])
    const verify=await renderGuard(state().doc,0,3,true,true)
    await expect(verify()).rejects.toThrow('недоступен')
  })
  it('переход на другой проект и настройка кроссфейдов также прерывают экспорт',async()=>{
    io.mockResolvedValue(['one'])
    const verify=await renderGuard(state().doc,0,3,true,true)
    useEditor.setState({autoCrossfade:false})
    await expect(verify()).rejects.toThrow('проекта')
    newProject()
    await expect(verify()).rejects.toThrow('проекта')
  })
})
