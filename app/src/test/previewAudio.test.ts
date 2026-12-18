import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeEvent, newProject, useEditor } from '@/store/editor'
import { PreviewAudio } from '@/engine/previewAudio'
import { nativeAudio } from '@/engine/audio'

vi.mock('@/engine/audio', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/engine/audio')>(),
  nativeAudio: vi.fn(),
}))

const decode = vi.mocked(nativeAudio)
const buffer = { duration: 6.05 } as AudioBuffer
const state = useEditor.getState

function audioHarness() {
  const sources: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; playbackRate: { value: number } }[] = []
  const param = () => ({ value: 1, setValueCurveAtTime: vi.fn() })
  const node = { connect: (dest: AudioNode) => dest, disconnect: vi.fn() }
  const input = node as unknown as AudioNode
  const ctx = {
    currentTime: 0,
    sampleRate: 48000,
    createGain: () => ({ ...node, gain: param() }),
    createStereoPanner: () => ({ ...node, pan: param() }),
    createBufferSource() {
      const src = { ...node, disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), playbackRate: param() }
      sources.push(src)
      return src
    },
  }
  const player = new PreviewAudio(ctx as unknown as BaseAudioContext)
  const sync = (time: number, rate = 1, end = Infinity) => player.sync(state().doc, time, time / rate, rate, end, () => input)
  return { sources, player, sync, ctx }
}

describe('планирование звука превью', () => {
  beforeEach(() => {
    decode.mockReset().mockResolvedValue(buffer)
    newProject()
    const doc = state().doc
    const clip = makeEvent({ mediaId: 'original', kind: 'audio', trackId: doc.tracks[1].id, start: 0, length: 14, offset: 2 })
    useEditor.setState({
      doc: { ...doc, events: [clip] },
      media: [{ id: 'original', name: 'clip.mov', kind: 'video', url: 'asset://x', path: '/clip.mov', size: 10, mime: '', duration: 50,
        width: 1920, height: 1080, hasVideo: true, hasAudio: true, thumbs: [], peaks: null, peaksRate: 200, status: 'ready' }],
    })
  })

  it('один клип имеет один голос при повторной синхронизации, пропуске кадров и обновлении волны', async () => {
    const { sources, player, sync } = audioHarness()
    await player.prime(state().doc, 0)
    await Promise.all([sync(0), sync(0.1), sync(0.2)])
    useEditor.setState({ media: state().media.map((m) => ({ ...m, peaks: new Float32Array(10) })) })
    await sync(2)
    expect(sources).toHaveLength(1)
    expect(decode).toHaveBeenCalledOnce()
    expect(sources[0].start).toHaveBeenCalledWith(0, 0)
    expect(sources[0].stop).toHaveBeenCalledWith(6)
    await sync(5.5)
    expect(sources[1].start).toHaveBeenCalledWith(6, 0)
    expect(sources[1].stop).toHaveBeenCalledWith(12)
    await sync(6.1)
    expect(sources).toHaveLength(2)
    expect(sources[0].disconnect).toHaveBeenCalledOnce()
    player.stop()
    expect(sources[1].disconnect).toHaveBeenCalledOnce()
  })

  it('запоздавшее декодирование не запускает звук после остановки', async () => {
    const { sources, player, sync } = audioHarness()
    const pending = sync(0)
    player.stop()
    await pending
    expect(sources).toHaveLength(0)
    await sync(3)
    expect(sources[0].start).toHaveBeenCalledWith(3, 3)
  })

  it('поздний старт догоняет курсор, при 2× и цикле учитывает границу выделения', async () => {
    const { sources, sync, ctx } = audioHarness()
    const pending = sync(0, 2, 4)
    ctx.currentTime = 0.125
    await pending
    expect(sources[0].start).toHaveBeenCalledWith(0.125, 0.25)
    expect(sources[0].playbackRate.value).toBe(2)
    expect(sources[0].stop).toHaveBeenCalledWith(2)
  })

  it('перемещение, выключение и удаление клипа освобождают прежние источники', async () => {
    const { sources, sync } = audioHarness()
    await sync(0)
    const doc = state().doc
    const moved = { ...doc.events[0], start: 1 }
    useEditor.setState({ doc: { ...doc, events: [moved] } })
    await sync(0.5)
    expect(sources[0].disconnect).toHaveBeenCalledOnce()
    expect(sources[1].start).toHaveBeenCalledWith(1, 0)
    useEditor.setState({ doc: { ...doc, events: [{ ...moved, mute: true }] } })
    await sync(1)
    expect(sources[1].disconnect).toHaveBeenCalledOnce()
    useEditor.setState({ doc })
    await sync(1)
    useEditor.setState({ doc: { ...doc, events: [] } })
    await sync(1)
    expect(sources[2].disconnect).toHaveBeenCalledOnce()
  })

  it('разные события одного файла микшируются независимо, декодирование общее', async () => {
    const { sources, sync } = audioHarness()
    const doc = state().doc
    useEditor.setState({ doc: { ...doc, events: [...doc.events, { ...doc.events[0], id: 'second' }] } })
    await sync(0)
    expect(sources).toHaveLength(2)
    expect(decode).toHaveBeenCalledOnce()
  })

  it('быстрые перемотки отменяют ожидающее чтение и не запускают устаревшие фрагменты', async () => {
    const { sources, player, sync } = audioHarness()
    let release!: (value: AudioBuffer) => void
    const blocked = new Promise<AudioBuffer>((resolve) => { release = resolve })
    decode.mockReturnValue(blocked)
    const doc = state().doc
    useEditor.setState({ doc: { ...doc, events: [{ ...doc.events[0], length: 48 }] } })
    const jobs = [0, 6, 12, 18, 24, 30, 36].map((t) => {
      player.stop()
      return sync(t)
    })
    expect(decode).toHaveBeenCalledTimes(3)
    release(buffer)
    await Promise.all(jobs)
    expect(decode).toHaveBeenCalledTimes(4)
    expect(sources).toHaveLength(1)
    expect(sources[0].start).toHaveBeenCalledWith(36, 0)
  })
})
