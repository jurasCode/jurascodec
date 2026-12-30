import { describe, expect, it } from 'vitest'
import { shortToSource, sourceToShort, focusFor, newShort, pickFragments, shortDoc, shortLength, smoothPath, subGen, subItems, wordTimes } from '@/lib/shorts'
import { karaokeAt } from '@/lib/titles'

describe('Студия Shorts', () => {
  it('авто-кадр: дрожание сглаживается, склейка — сразу', () => {
    const pts = [...Array(30)].map((_, i) => ({ t: i / 6, x: 0.3 + (i % 2 ? 0.02 : -0.02) }))
    pts.push(...[...Array(12)].map((_, i) => ({ t: 7 + i / 6, x: 0.8 })))
    const k = smoothPath(pts)
    const early = k.filter((p) => p.t < 4.9)
    expect(Math.max(...early.map((p) => p.x)) - Math.min(...early.map((p) => p.x))).toBeLessThan(0.03)
    expect(k[k.length - 1].x).toBeCloseTo(0.8, 2)
  })
  it('фокус по точке в кадре', () => {
    expect(focusFor(0.5, 3, 1)).toBe(0)
    expect(focusFor(1, 3, 1)).toBe(1)
    expect(focusFor(0.6, 3, 1)).toBeCloseTo(0.3)
  })
  it('фрагменты режутся в паузах и не пересекаются', () => {
    const env = [...Array(600)].map((_, i) => (i % 150 < 6 ? 0.001 : 0.2 + 0.1 * Math.sin(i)))
    const fr = pickFragments(env, 0.1, 60, 5)
    expect(fr.length).toBeGreaterThan(0)
    for (const f of fr) {
      expect(f.end - f.start).toBeGreaterThanOrEqual(20)
      expect(f.end - f.start).toBeLessThanOrEqual(60)
    }
    for (let i = 1; i < fr.length; i++) expect(fr[i].start).toBeGreaterThanOrEqual(fr[i - 1].end)
  })
  it('стоп-кадр баннера удлиняет ролик, субтитры сдвигаются', () => {
    const c = { ...newShort(10, 20, 1), subs: [{ start: 6, end: 7, text: 'после' }], banner: { at: 5, dur: 2, freeze: true, title: 'A', subtitle: '', cta: '', paid: false } }
    expect(shortLength(c)).toBe(12)
    const d = shortDoc({ tracks: [], events: [], markers: [], regions: [] }, c, 1920, 1080)
    const sub = d.events.find((e) => e.trackId === '__ssub')!
    expect(sub.start).toBe(8)
    const vid = d.events.filter((e) => e.trackId === '__sv1')
    expect(vid.map((e) => [e.start, e.length, e.offset])).toEqual([
      [0, 5, 10],
      [5, 2, 15],
      [7, 5, 15],
    ])
  })
  it('«Крупно по слову» делит фразу на слова', () => {
    const c = { ...newShort(0, 5, 1), subStyle: 'word' as const, subs: [{ start: 0, end: 2, text: 'раз два,' }] }
    const w = subItems(c)
    expect(w.map((x) => x.text)).toEqual(['раз', 'два,'])
    expect(w[1].end).toBeCloseTo(2)
    expect(subGen('word', w[1].text).text).toBe('ДВА')
  })
  it('караоке: текущее слово по времени и подскок', () => {
    expect(karaokeAt({ words: [0, 0.5, 1] }, 0.3)).toEqual({ i: 0, pop: 0 })
    expect(karaokeAt({ words: [0, 0.5, 1] }, 0.56).i).toBe(1)
    expect(karaokeAt({ words: [0, 0.5, 1] }, 0.56).pop).toBeCloseTo(0.5)
  })
  it('распознанные слова держатся, пока текст не правили; после правки — поровну', () => {
    const p = { start: 0, end: 3, text: 'один два три', words: [0, 1.4, 2] }
    expect(wordTimes(p)).toEqual([0, 1.4, 2])
    expect(wordTimes({ ...p, text: 'один два' }).length).toBe(2)
  })
})

describe('вложенный клип со скоростью', () => {
  it('стоп-кадр (скорость ≈ 0) держит кадр всю длину события', async () => {
    const { mapNested } = await import('@/lib/flatten')
    const { makeEvent } = await import('@/store/editor')
    const tr = { id: 't', kind: 'video' as const, name: '', mute: false, solo: false, level: 1, pan: 0, color: '', height: 60 }
    const inner = { tracks: [tr], events: [makeEvent({ trackId: 't', kind: 'video', start: 0, length: 3, mediaId: 'm' })] }
    const E = { ...makeEvent({ trackId: 'o', kind: 'video', start: 5, length: 4 }), nestId: 'n', offset: 1, rate: 1e-6 }
    const [ev] = mapNested(E, tr, inner).events
    expect(ev.start).toBe(5)
    expect(ev.length).toBe(4)
    expect(ev.offset).toBeCloseTo(1)
    expect(ev.rate).toBeCloseTo(1e-6)
  })

  it('Студия Shorts сохраняет вертикальное заполнение 9:16 и авто-кадр на стабилизированном клипе с Pan/Crop', async () => {
    const { flatDoc } = await import('@/lib/flatten')
    const { motionAt } = await import('@/lib/automation')
    const { makeEvent } = await import('@/store/editor')
    const tr = { id: 'v1', kind: 'video' as const, name: 'V1', mute: false, solo: false, level: 1, pan: 0, color: '#fff', height: 60 }
    // клип на основном таймлайне со стабилизацией (Pan/Crop: масштаб 1,05 и сдвиг по X)
    const clip = makeEvent({
      trackId: 'v1',
      kind: 'video',
      start: 0,
      length: 10,
      mediaId: 'm1',
      panCrop: [
        { t: 0, x: 0.02, y: -0.01, scale: 1.05, rotation: 0 },
        { t: 10, x: -0.02, y: 0.01, scale: 1.05, rotation: 0 },
      ],
    })
    const base = { tracks: [tr], events: [clip], markers: [], regions: [] }
    const short = { ...newShort(2, 8, 1), mode: 'fill' as const, focus: 0.5 }
    const flat = flatDoc(shortDoc(base, short, 1920, 1080))
    const ev = flat.events.find((e) => e.mediaId === 'm1')!
    expect(ev.panCrop?.length).toBeGreaterThanOrEqual(2)
    // масштаб 16:9 → 9:16 ≈ 3,16 × стабилизация 1,05 ≈ 3,32 (раньше сбрасывался обратно в 1,05)
    const m0 = motionAt(ev.panCrop, 0)
    expect(m0.scale).toBeGreaterThan(3.2)
    // сдвиг фокуса Shorts (отрицательный при focus > 0) тоже сохранён
    expect(m0.x).toBeLessThan(-0.4)
  })

  it('рекламное видео 9:16 ложится поверх стоп-кадра, а его звук приглушается под диктора', async () => {
    const { useEditor } = await import('@/store/editor')
    useEditor.setState({
      media: [
        {
          id: 'ad-vid',
          name: 'ad.mp4',
          kind: 'video',
          url: 'x',
          size: 100,
          mime: 'video/mp4',
          duration: 6,
          width: 1080,
          height: 1920,
          hasVideo: true,
          hasAudio: true,
          thumbs: [],
          peaks: null,
          peaksRate: 0,
          status: 'ready',
        },
        {
          id: 'ad-vo',
          name: 'vo.wav',
          kind: 'audio',
          url: 'y',
          size: 50,
          mime: 'audio/wav',
          duration: 7.5,
          width: 0,
          height: 0,
          hasVideo: false,
          hasAudio: true,
          thumbs: [],
          peaks: null,
          peaksRate: 0,
          status: 'ready',
        },
      ],
    })
    const c = {
      ...newShort(0, 15, 1),
      banner: {
        at: 4,
        dur: 8,
        freeze: true,
        layout: 'full' as const,
        visual: 'video' as const,
        title: 'Скидка',
        subtitle: '',
        cta: 'Переходи',
        mediaId: 'ad-vid',
        paid: true,
        voice: { text: 'Текст диктора', mediaId: 'ad-vo', engine: 'gemini' as const },
      },
    }
    const d = shortDoc({ tracks: [], events: [], markers: [], regions: [] }, c, 1920, 1080)
    const adVid = d.events.find((e) => e.trackId === '__sbi' && e.mediaId === 'ad-vid')!
    expect(adVid).toBeTruthy()
    expect(adVid.length).toBe(8)
    // видео 6 с растягивается до 8 с (rate = 0,75), чтобы не оборвалось раньше озвучки
    expect(adVid.rate).toBeCloseTo(0.75)
    // диктор на полной громкости, фон видео приглушён
    const vo = d.events.find((e) => e.trackId === '__sva')!
    const bg = d.events.find((e) => e.trackId === '__svab')!
    expect(vo.level).toBe(1)
    expect(bg.level).toBeLessThan(0.2)
  })
})

it('размытие и стоп-кадр не дублируют звук внутри вложенного клипа', async () => {
  const { flatDoc } = await import('@/lib/flatten')
  const { makeTrack, makeEvent } = await import('@/store/editor')
  const host = makeTrack('video', 0)
  const tracks = [makeTrack('audio', 0), makeTrack('video', 1)]
  const events = tracks.map((t) => makeEvent({ kind: t.kind, trackId: t.id, mediaId: 'test', start: 0, length: 10 }))
  const base = {
    tracks: [host], markers: [], regions: [],
    nests: { nested: { id: 'nested', name: 'вложенный', tracks, events } },
    events: [makeEvent({ kind: 'video', trackId: host.id, nestId: 'nested', start: 0, length: 10 })],
  }
  const short = { ...newShort(0, 10, 1), mode: 'blur' as const, banner: { at: 4, dur: 2, freeze: true, title: 'A', subtitle: '', cta: '', paid: false } }
  const audio = flatDoc(shortDoc(base, short, 1920, 1080)).events.filter((e) => e.kind === 'audio')
  expect(audio.map((e) => [e.start, e.length, e.offset])).toEqual([[0, 4, 0], [6, 6, 4]])
})


describe('Часы готового ролика',()=>{
  it('останавливает только исходный таймкод и возвращается к оригиналу после рекламы',()=>{
    const c={...newShort(10,18,1),banner:{at:3,dur:2,freeze:true,paid:false,title:'',subtitle:'',cta:''}}
    expect([0,2,3,4,5,6,9,10].map(t=>shortToSource(c,t))).toEqual([10,12,13,13,13,14,17,18])
    expect([9,10,12,13,14,18,19].map(t=>sourceToShort(c,t))).toEqual([0,0,2,3,6,10,10])
  })
  it('начало и конец ролика не теряют длительность при сдвиге баннера к границе',()=>{
    for(const at of [0,5]){
      const c={...newShort(4,9,1),banner:{at,dur:1,freeze:true,paid:false,title:'',subtitle:'',cta:''}}
      expect(shortToSource(c,at+.5)).toBe(4+at)
      expect(shortToSource(c,6)).toBe(9)
      expect(sourceToShort(c,4)).toBe(0)
    }
  })
})
