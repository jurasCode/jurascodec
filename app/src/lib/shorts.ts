// Студия Shorts, этап 1: ролики — отрезки основного таймлайна, перекадрированные в 9:16 (1080×1920).
// Рендер: временный документ, где весь таймлайн — вложенный (nest) клип с Pan/Crop под вертикальный кадр;
// дальше работает обычный рендер jurasCodec (умный путь, Pan/Crop, размытие).

import type { Doc, Fx, ShortClip, TLEvent, Track } from '@/store/types'
import { makeEvent, uid, useEditor } from '@/store/editor'

export const SHORT_W = 1080
export const SHORT_H = 1920

/** Сколько раз увеличить кадр проекта, чтобы он заполнил вертикальный кадр по высоте. */
export function coverScale(projW: number, projH: number) {
  // кадр проекта вписывается в 1080×1920 по ширине: его высота = 1080·h/w
  return SHORT_H / ((SHORT_W * projH) / projW)
}

/** Pan/Crop для режима «заполнить»: масштаб и сдвиг по фокусу (−1…1). */
export function fillMotion(c: ShortClip, projW: number, projH: number) {
  const s = coverScale(projW, projH) * Math.max(1, c.zoom)
  const maxShift = Math.max(0, (s - 1) / 2) // в долях ширины кадра
  return { x: -Math.max(-1, Math.min(1, c.focus)) * maxShift, y: 0, scale: s, rotation: 0 }
}

export function newShort(start: number, end: number, n: number): ShortClip {
  return { id: uid(), name: `Shorts ${n}`, start, end, mode: 'fill', focus: 0, zoom: 1, blur: 24 }
}

const track = (id: string, kind: 'video' | 'audio', name: string): Track => ({ id, kind, name, mute: false, solo: false, level: 1, pan: 0, color: '#333', height: 60 })

/** Временный документ ролика: таймлайн проекта как вложенный клип в вертикальном кадре. */
export function shortDoc(doc: Doc, c: ShortClip, projW: number, projH: number): Doc {
  const len = c.end - c.start
  const full = '__short_full__'
  const bg = '__short_bg__'
  const nests = {
    ...(doc.nests ?? {}),
    [full]: { id: full, name: c.name, tracks: doc.tracks, events: doc.events },
    // фон — только видео, без звука (иначе звук задвоится)
    [bg]: { id: bg, name: 'фон', tracks: doc.tracks.filter((t) => t.kind === 'video'), events: doc.events.filter((e) => e.kind === 'video') },
  }
  const tracks: Track[] = [track('__sv1', 'video', 'Ролик')]
  const ev = (trackId: string, nestId: string, extra: Partial<TLEvent>): TLEvent => ({
    ...makeEvent({ trackId, kind: 'video', start: 0, length: len }),
    nestId,
    offset: c.start,
    name: c.name,
    ...extra,
  })
  const events: TLEvent[] = []
  if (c.mode === 'fill') {
    events.push(ev('__sv1', full, { panCrop: [{ t: 0, ...fillMotion(c, projW, projH) }] }))
  } else {
    events.push(ev('__sv1', full, c.zoom > 1 ? { panCrop: [{ t: 0, x: 0, y: 0, scale: c.zoom, rotation: 0 }] } : {}))
    if (c.mode === 'blur') {
      tracks.push(track('__sv2', 'video', 'Фон'))
      const fx: Fx[] = [
        { id: 'sb', type: 'blur', amount: Math.max(0, c.blur) },
        { id: 'sd', type: 'brightness', amount: 0.75 },
      ]
      events.push(ev('__sv2', bg, { fx, panCrop: [{ t: 0, x: 0, y: 0, scale: coverScale(projW, projH) * 1.05, rotation: 0 }] }))
    }
  }
  return { tracks, events, markers: [], regions: [], nests, buses: doc.buses }
}

/** Отрендерить ролик в файл 1080×1920. Документ проекта на время рендера подменяется и потом возвращается как был. */
export async function renderShort(c: ShortClip, outPath: string, quality: 'low' | 'medium' | 'high', onProgress: (p: number) => void, signal: AbortSignal) {
  const ex = await import('@/engine/export')
  const { setDocLocked } = await import('@/lib/projectFile')
  const s = useEditor.getState()
  const saved = { doc: s.doc, project: s.project, cursor: s.cursor, selectedIds: s.selectedIds }
  if (s.playing) (await import('@/engine/player')).player.stop()
  setDocLocked(true)
  try {
    useEditor.setState({ doc: shortDoc(s.doc, c, s.project.width, s.project.height), project: { ...s.project, width: SHORT_W, height: SHORT_H }, selectedIds: [] })
    return await ex.exportJurasCodec(
      { preset: 'jurascodec', quality, scale: 1, range: { start: 0, end: c.end - c.start }, audio: true, signal, onProgress: (p) => onProgress(p) },
      outPath,
    )
  } finally {
    useEditor.setState(saved)
    setDocLocked(false)
  }
}

/** Безопасное имя файла из названия ролика. */
export const shortFileName = (c: ShortClip) => `${c.name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Shorts'}.mp4`
