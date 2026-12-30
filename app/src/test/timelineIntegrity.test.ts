import { beforeEach, describe, expect, it } from 'vitest'
import * as E from '@/store/editor'
import { flatDoc } from '@/lib/flatten'
import { envAt } from '@/lib/automation'
import { fxAt } from '@/lib/fxkeys'

const { useEditor } = E
const state = useEditor.getState
const gen = { type: 'solid' as const, color: '#000', color2: '#000', text: '' }
const events = () => state().doc.events
const track = () => state().doc.tracks[0]
const video = () => {
  const d = flatDoc(state().doc)
  return d.tracks.find((t) => t.id === d.events[0].trackId)!
}

beforeEach(() => {
  E.newProject({ fps: 30 })
  useEditor.setState({ quantizeFrames: true, autoRipple: false, ignoreGrouping: false })
  E.placeGenerator(gen, 'A', 2)
})

describe('согласованность выделения, риппла и истории', () => {
  it('удаление дорожки снимает выделение её событий и самой дорожки', () => {
    useEditor.setState({ selectedTrackId: track().id })
    E.deleteTrack(track().id)
    expect(state().selectedIds).toEqual([])
    expect(state().selectedTrackId).toBeNull()
  })
  it('после обрезки выделены только оставшиеся клипы', () => {
    E.placeGenerator(gen, 'B', 8)
    E.selectAll()
    E.setTimeSel(2, 6)
    E.trimToSelection()
    expect(state().selectedIds).toEqual(events().map(e => e.id))
  })
  it('вставка после удаления исходной дорожки сохраняет клип и действительное выделение', () => {
    E.copySelection()
    E.deleteTrack(track().id)
    E.paste()
    expect(events()).toHaveLength(1)
    expect(state().selectedIds).toEqual([events()[0].id])
    expect(track().kind).toBe('video')
  })
  it('сдвиг группы к нулю не меняет интервал между клипами', () => {
    E.placeGenerator(gen, 'B', 7)
    E.selectAll()
    E.groupSelected()
    E.nudgeSelected(-3)
    expect(events().map(e => e.start)).toEqual([0, 5])
  })
  it('автосдвиг не считает пересечение двух удалённых клипов дважды', () => {
    E.placeGenerator(gen, 'B', 5)
    E.selectAll()
    const ids = state().selectedIds
    E.placeGenerator(gen, 'C', 11)
    useEditor.setState({ autoRipple: true, selectedIds: ids })
    E.deleteSelection()
    expect(events()[0].start).toBe(3)
  })
  it('вырезка времени сдвигает регионы и сохраняет порядок точек огибающей', () => {
    E.setTimeSel(8, 10)
    E.insertRegion()
    E.updateTrack(track().id, { levelEnv: [1, 4, 6, 8].map(t => ({ t, v: t / 10 })) }, 'огибающая')
    useEditor.setState({ autoRipple: true })
    E.deleteTimeRange(2, 5)
    expect(state().doc.regions[0]).toMatchObject({ start: 5, end: 7 })
    const times = track().levelEnv!.map(p => p.t)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(envAt(track().levelEnv, 3, 0)).toBeCloseTo(0.6)
  })
  it('команда риппла всех дорожек переносит регионы вместе с маркерами', () => {
    E.setTimeSel(8, 10)
    E.insertRegion()
    E.deleteSelection()
    E.postEditRipple('all')
    expect(state().doc.regions[0]).toMatchObject({ start: 3, end: 5 })
  })
})

describe('вложенный монтаж', () => {
  it('сворачивание не применяет уровень и движение родительской дорожки дважды', () => {
    E.updateTrack(track().id, { level: 0.5, motion: { x: 0, y: 0, scale: 2, rotation: 0 } }, 'параметры')
    E.nestSelected()
    expect(video().level).toBe(0.5)
    expect(video().motion?.scale).toBe(2)
  })
  it('Solo родительской дорожки не скрывает её вложенный клип', () => {
    E.updateTrack(track().id, { solo: true }, 'соло')
    E.nestSelected()
    expect(video().solo).toBe(true)
  })
  it('вложенная сцена сохраняет маркеры, регионы и Shorts в файле и при выходе', () => {
    const id = E.nestSelected()!
    E.enterNest(id)
    E.setCursor(1)
    E.insertMarker()
    E.setTimeSel(1, 2)
    E.insertRegion()
    E.commit('Shorts', d => ({ ...d, shorts: [{ id: 's', name: 'S', start: 0, end: 1, mode: 'fit', zoom: 1, blur: 20, focus: 0 }] }))
    const file = JSON.parse(JSON.stringify(E.serialize()))
    E.exitNest()
    E.enterNest(id)
    expect(state().doc.markers[0]?.time).toBe(1)
    E.load(file)
    E.enterNest(id)
    expect(state().doc.regions[0]?.end).toBe(2)
    expect(state().doc.shorts?.[0]?.name).toBe('S')
  })
  it('изменение микшерной шины во вложенной сцене переживает выход и отменяется одним шагом', () => {
    const bus = { id: 'bus', name: 'Музыка', color: '#333', level: 0.7, mute: false }
    E.commit('шина', d => ({ ...d, buses: [bus] }))
    const id = E.nestSelected()!
    E.enterNest(id)
    expect(state().doc.buses?.[0]).toEqual(bus)
    E.commit('уровень', d => ({ ...d, buses: [{ ...bus, level: 0.3 }] }))
    E.exitNest()
    expect(state().doc.buses?.[0].level).toBe(0.3)
    E.undo()
    expect(state().doc.buses?.[0].level).toBe(0.7)
  })
  it('переход внутрь ускоренной сцены переносит курсор по времени источника и останавливает плеер', () => {
    const id = E.nestSelected()!
    E.updateEvents([id], e => ({ ...e, rate: 2, length: 2.5 }), 'скорость')
    useEditor.setState({ cursor: 3, playing: true, playOrigin: 2 })
    E.enterNest(id)
    expect(state().cursor).toBe(2)
    expect(state().playing).toBe(false)
    E.exitNest()
    expect(state().cursor).toBe(3)
  })
  it('время ключей внутреннего эффекта меняется вместе со скоростью сцены', () => {
    E.updateEvents(state().selectedIds, e => ({ ...e, fx: [{ id: 'fx', type: 'brightness', amount: 1, keys: [{ t: 0, amount: 0 }, { t: 4, amount: 1 }] }] }), 'эффект')
    const id = E.nestSelected()!
    E.updateEvents([id], e => ({ ...e, rate: 2, length: 2.5 }), 'скорость')
    const inner = flatDoc(state().doc).events[0]
    expect(fxAt(inner.fx[0], 1).amount).toBeCloseTo(0.5)
  })
  it('сворачивание и разворачивание сохраняют связь сгруппированных событий', () => {
    E.placeGenerator(gen, 'B', 7)
    E.selectAll()
    E.groupSelected()
    const id = E.nestSelected()!
    E.expandNest(id)
    expect(events()[0].groupId).toBeTruthy()
    expect(events()[1].groupId).toBe(events()[0].groupId)
  })
})
