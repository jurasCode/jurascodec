import { beforeEach, describe, expect, it } from 'vitest'
import * as E from '@/store/editor'

const { useEditor } = E
const st = () => useEditor.getState()
const gen = { type: 'solid' as const, color: '#000', color2: '#000', text: '' }

/** Новый проект 30 к/с с одной видеодорожкой и двумя событиями: [0–5) и [5–10). */
function setup() {
  E.newProject({ fps: 30 })
  useEditor.setState({ quantizeFrames: true, autoRipple: false, ignoreGrouping: false })
  E.placeGenerator(gen, 'A', 0)
  E.placeGenerator(gen, 'B', 5)
  return st().doc.events
}

describe('монтаж', () => {
  beforeEach(setup)

  it('разрезание в позиции курсора и отмена/повтор', () => {
    E.setCursor(2)
    useEditor.setState({ selectedIds: [] })
    E.splitAt()
    expect(st().doc.events).toHaveLength(3)
    E.undo()
    expect(st().doc.events).toHaveLength(2)
    E.redo()
    expect(st().doc.events).toHaveLength(3)
  })

  it('разрезание учитывает скорость события: смещение исходника = время × скорость', () => {
    const a = st().doc.events[0]
    E.updateEvents([a.id], (e) => ({ ...e, rate: 2 }), 'скорость')
    E.setCursor(1)
    E.selectEvents([a.id])
    E.splitAt()
    const right = st().doc.events.find((e) => e.start === 1)!
    expect(right.offset).toBeCloseTo(2)
    expect(right.rate).toBe(2)
  })

  it('удаление с автосдвигом закрывает дыру', () => {
    useEditor.setState({ autoRipple: true })
    E.selectEvents([st().doc.events[0].id])
    E.deleteSelection()
    expect(st().doc.events).toHaveLength(1)
    expect(st().doc.events[0].start).toBe(0)
  })

  it('post-edit ripple (F) после удаления без автосдвига', () => {
    E.selectEvents([st().doc.events[0].id])
    E.deleteSelection()
    expect(st().doc.events[0].start).toBe(5)
    E.postEditRipple('tracks')
    expect(st().doc.events[0].start).toBe(0)
  })

  it('обрезка по выделению времени', () => {
    E.setTimeSel(1, 7)
    useEditor.setState({ selectedIds: [] })
    E.trimToSelection()
    const evs = [...st().doc.events].sort((x, y) => x.start - y.start)
    expect(evs[0].start).toBe(1)
    expect(evs[0].length).toBeCloseTo(4)
    expect(evs[1].length).toBeCloseTo(2)
  })

  it('группировка: удаление выделенного события удаляет всю группу', () => {
    const [a, b] = st().doc.events
    E.selectEvents([a.id, b.id])
    E.groupSelected()
    E.selectEvents([a.id])
    E.deleteSelection()
    expect(st().doc.events).toHaveLength(0)
  })

  it('маркеры: вставка и переход', () => {
    E.setCursor(3)
    E.insertMarker()
    E.setCursor(0)
    E.jumpMarker(1)
    expect(st().cursor).toBeCloseTo(3)
  })
})

describe('формат проекта', () => {
  beforeEach(setup)

  it('сохранение → загрузка сохраняет дорожки, события, скорость и пути к медиа', () => {
    E.updateEvents([st().doc.events[0].id], (e) => ({ ...e, rate: 1.5 }), 'скорость')
    useEditor.setState({
      media: [
        { id: 'm1', name: 'clip.mp4', kind: 'video', url: 'asset://x', path: '/Users/x/clip.mp4', size: 10, mime: '', duration: 4,
          width: 1920, height: 1080, hasVideo: true, hasAudio: true, thumbs: [], peaks: null, peaksRate: 0, status: 'ready' },
      ],
    })
    const file = JSON.parse(JSON.stringify(E.serialize('test')))
    expect(file.format).toBe(E.PROJECT_FORMAT)
    expect(file.version).toBe(E.PROJECT_VERSION)
    E.newProject()
    E.load(file, '/tmp/p.jcproj')
    expect(st().doc.events).toHaveLength(2)
    expect(st().doc.events[0].rate).toBe(1.5)
    expect(st().media[0].path).toBe('/Users/x/clip.mp4')
    expect(st().media[0].status).toBe('offline') // подключение — после проверки файла на диске
    expect(st().projectPath).toBe('/tmp/p.jcproj')
  })

  it('открывает проекты версии 1 (без путей, без регионов)', () => {
    const v1 = {
      format: 'jurascodec-project', version: 1, notes: '',
      project: { name: 'Старый', width: 1280, height: 720, fps: 25, sampleRate: 48000 },
      doc: { tracks: [], events: [], markers: [] },
      media: [{ id: 'm', name: 'a.mov', kind: 'video', size: 1, mime: '', duration: 2, width: 1, height: 1, hasVideo: true, hasAudio: false }],
    }
    E.load(v1 as never)
    expect(st().project.name).toBe('Старый')
    expect(st().doc.regions).toEqual([])
    expect(st().media[0].path).toBeNull()
  })

  it('отказывается открывать чужие файлы и проекты из будущих версий', () => {
    expect(() => E.load({ format: 'x' } as never)).toThrow()
    expect(() => E.load({ ...E.serialize(), version: 99 } as never)).toThrow(/новее|новой/)
  })
})

describe('normalizeDoc', () => {
  it('дополняет недостающие поля и отбрасывает битые записи', () => {
    const d = E.normalizeDoc({
      tracks: [{ id: 't1', kind: 'video' } as never, { kind: 'bad' } as never],
      events: [
        { id: 'e1', trackId: 't1', kind: 'video', start: 1, length: 2 } as never,
        { id: 'e2', trackId: 'nope', kind: 'video', start: 0, length: 1 } as never,
      ],
    })
    expect(d.tracks).toHaveLength(1)
    expect(d.tracks[0].height).toBeGreaterThan(0)
    expect(d.events).toHaveLength(1)
    expect(d.events[0].fx).toEqual([])
    expect(d.events[0].level).toBe(1)
    expect(d.markers).toEqual([])
  })
  it('без таймлайна — понятная ошибка', () => {
    expect(() => E.normalizeDoc(undefined)).toThrow(/повреждён/)
  })
})

describe('переходы между проектами', () => {
  beforeEach(setup)

  it('открытие и создание проекта останавливают транспорт и очищают старое выделение', () => {
    const file = E.serialize()
    for (const change of [() => E.load(file), () => E.newProject()]) {
      useEditor.setState({ playing: true, playRate: 2, playOrigin: 8, loop: true, trimmer: { mediaId: 'old', in: 1, out: 9 }, missingMedia: ['old'], selectedTrackId: 'old' })
      change()
      expect(st()).toMatchObject({ playing: false, playRate: 1, playOrigin: 0, loop: false, trimmer: null, missingMedia: [], selectedTrackId: null })
    }
  })

  it('громкость мастера и отключение звука восстанавливаются только у своего проекта', () => {
    useEditor.setState({ masterLevel: 0.6, masterMute: true })
    const file = E.serialize()
    E.newProject()
    expect(st()).toMatchObject({ masterLevel: 1, masterMute: false })
    E.load(file)
    expect(st()).toMatchObject({ masterLevel: 0.6, masterMute: true })
  })

  it('битые настройки не заменяют текущую работу', () => {
    const before = st()
    const file = E.serialize()
    expect(() => E.load({ ...file, project: { ...file.project, fps: 0 } })).toThrow(/повреждён/)
    expect(st()).toBe(before)
  })

  it('отмена вставки не оставляет выделенным несуществующий клип', () => {
    E.undo()
    expect(st().selectedIds).toEqual([])
    E.splitAt(2)
    expect(st().doc.events).toHaveLength(2)
  })
})

describe('обрезка исходника', () => {
  beforeEach(setup)

  it.each([true, false])('разрезание с кривой скорости и reverse=%s не меняет ни одну позицию исходника', (reverse) => {
    const e = st().doc.events[0]
    E.selectEvents([e.id])
    E.updateEvents([e.id], (x) => ({ ...x, reverse, offset: 2, rate: 1.5, speedEnv: [{ t: 0, v: 1 }, { t: 3, v: 2 }, { t: 5, v: 0.75 }] }), 'скорость')
    const original = st().doc.events[0]
    E.splitAt(2.5)
    for (const part of st().doc.events.filter((x) => x.name === 'A')) {
      for (const t of [0, 0.1, 0.5, 1, 2.5]) expect(E.srcTime(part, t)).toBeCloseTo(E.srcTime(original, part.start + t))
    }
  })

  it('обрезка реверса сохраняет правый край исходника и положение ключей', () => {
    const e = st().doc.events[0]
    E.selectEvents([e.id])
    E.updateEvents([e.id], (x) => ({ ...x, reverse: true, offset: 7, panCrop: [{ t: 2, x: 0.5 }] }), 'реверс')
    E.setTimeSel(1, 4)
    E.trimToSelection()
    expect(st().doc.events[0]).toMatchObject({ start: 1, length: 3, offset: 8, panCrop: [{ t: 1, x: 0.5 }] })
  })

  it('после удаления диапазона у левой и правой частей независимые группы видео и звука', () => {
    const doc = st().doc
    const events = doc.tracks.map((t) => E.makeEvent({ trackId: t.id, kind: t.kind, groupId: 'linked', start: 0, length: 10, reverse: true }))
    useEditor.setState({ doc: { ...doc, events } })
    E.deleteTimeRange(2, 5)
    const parts = st().doc.events
    expect(parts.map((e) => e.offset)).toEqual([8, 0, 8, 0])
    expect(E.expandGroups([parts[0].id])).toEqual([parts[0].id, parts[2].id])
    expect(E.expandGroups([parts[1].id])).toEqual([parts[1].id, parts[3].id])
  })
})
