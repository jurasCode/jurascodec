import { beforeEach, describe, expect, it } from 'vitest'
import * as E from '@/store/editor'
import { flatDoc } from '@/lib/flatten'
import type { MediaItem } from '@/store/types'

const { useEditor } = E
const st = () => useEditor.getState()
const gen = { type: 'solid' as const, color: '#000', color2: '#000', text: '' }

function setup() {
  E.newProject({ fps: 30 })
  useEditor.setState({ quantizeFrames: true, autoRipple: false, ignoreGrouping: false })
  E.placeGenerator(gen, 'A', 2) // [2–7)
  E.placeGenerator(gen, 'B', 7) // [7–12)
}

describe('вложенные таймлайны', () => {
  beforeEach(setup)

  it('свернуть: одно событие на месте выделения, содержимое разворачивается для плеера', () => {
    useEditor.setState({ selectedIds: st().doc.events.map((e) => e.id) })
    const id = E.nestSelected('Сцена')!
    const d = st().doc
    expect(d.events).toHaveLength(1)
    expect(d.events[0]).toMatchObject({ id, start: 2, length: 10 })
    const flat = flatDoc(d)
    expect(flat.events.map((e) => [e.start, e.length])).toEqual([
      [2, 5],
      [7, 5],
    ])
    const nest = Object.values(d.nests!)[0]
    expect(flat.tracks.length).toBe(d.tracks.length + nest.tracks.length) // виртуальные дорожки вложенного + исходные
  })

  it('обрезка вложенного события обрезает содержимое, эффекты события переходят на содержимое', () => {
    useEditor.setState({ selectedIds: st().doc.events.map((e) => e.id) })
    const id = E.nestSelected()!
    E.updateEvents([id], (e) => ({ ...e, start: 3, offset: 2, length: 4, fx: [{ id: 'f', type: 'grayscale', amount: 1 }] }), 'обрезка')
    const flat = flatDoc(st().doc).events
    // окно вложенного 2..6 → A[0–5) даёт 3..6 (смещение 2), B[5–10) даёт 6..7
    expect(flat.map((e) => [e.start, e.length, e.offset])).toEqual([
      [3, 3, 2],
      [6, 1, 0],
    ])
    expect(flat.every((e) => e.fx.some((f) => f.type === 'grayscale'))).toBe(true)
  })

  it('правка внутри и возврат — один шаг отмены; сохранение видит правку', () => {
    useEditor.setState({ selectedIds: [st().doc.events[0].id] })
    const id = E.nestSelected('Один')!
    E.enterNest(id)
    expect(st().nestStack).toHaveLength(1)
    const inner = st().doc.events[0]
    E.updateEvents([inner.id], (e) => ({ ...e, length: 2 }), 'короче')
    expect(E.rootDoc().nests![st().nestStack[0].nestId].events[0].length).toBe(2)
    E.exitNest()
    expect(st().nestStack).toHaveLength(0)
    const nest = Object.values(st().doc.nests!)[0]
    expect(nest.events[0].length).toBe(2)
    E.undo()
    expect(Object.values(st().doc.nests!)[0].events[0].length).toBe(5)
  })

  it('развернуть возвращает обычные события на новых дорожках', () => {
    useEditor.setState({ selectedIds: st().doc.events.map((e) => e.id) })
    const id = E.nestSelected()!
    E.expandNest(id)
    const evs = st().doc.events
    expect(evs.some((e) => e.nestId)).toBe(false)
    expect(evs.filter((e) => e.gen).map((e) => e.start).sort()).toEqual([2, 7])
  })
})

describe('мультикамера', () => {
  const media = (id: string): MediaItem => ({
    id, name: id, kind: 'video', url: 'x', size: 1, mime: 'video/mp4', duration: 100, width: 1920, height: 1080,
    hasVideo: true, hasAudio: true, thumbs: [], peaks: null, peaksRate: 0, status: 'ready',
  })
  beforeEach(() => {
    E.newProject({ fps: 30 })
    useEditor.setState({ media: [media('cam1'), media('cam2')], quantizeFrames: true })
    E.placeMedia('cam1', 0)
    E.placeMedia('cam2', 1, 'new:bottom')
    const ids = st().doc.events.filter((e) => e.kind === 'video').map((e) => e.id)
    useEditor.setState({ selectedIds: ids })
  })

  it('создание, ракурсы и переключение с разрезом при воспроизведении', () => {
    expect(E.createMulticam()).toBe(true)
    const mc = st().doc.events.find((e) => e.takes)!
    expect(mc.takes).toHaveLength(2)
    expect(st().multicamMode).toBe(true)
    // сетка ракурсов в превью
    expect(flatDoc(st().doc, true).events.filter((e) => e.id.startsWith(mc.id + '#'))).toHaveLength(2)
    useEditor.setState({ playing: true, cursor: 10 })
    E.multicamSwitch(1)
    const parts = st().doc.events.filter((e) => e.takes).sort((a, b) => a.start - b.start)
    expect(parts).toHaveLength(2)
    expect(parts[1]).toMatchObject({ start: 10, takeIndex: 1, mediaId: 'cam2' })
    expect(parts[1].offset).toBeCloseTo(9) // cam2 начинается на 1 с
    useEditor.setState({ playing: false })
  })
})

describe('синхронизация по звуку', () => {
  it('находит сдвиг огибающей', () => {
    const A = new Float32Array(300)
    const B = new Float32Array(600)
    for (const p of [20, 75, 140, 200, 260]) {
      A[p] = 1
      B[p + 123] = 0.5
    }
    const r = E.bestLag(A, B, 50)
    expect(r.lag).toBe(123)
    expect(r.score).toBeGreaterThan(0.99)
  })
})
