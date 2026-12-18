// Обмен: экспорт звука в WAV, импорт и экспорт субтитров SRT.
import { toast } from 'sonner'
import { mixAudioWindows } from '@/engine/export'
import { saveBlob, writeRender } from '@/lib/saveFile'
import { placeSubtitles, projectEnd, useEditor } from '@/store/editor'

/** WAV PCM 24 бит из AudioBuffer. */
export function encodeWav(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels
  const n = buf.length
  const bps = 3
  const data = new DataView(new ArrayBuffer(44 + n * ch * bps))
  const str = (o: number, t: string) => [...t].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  data.setUint32(4, 36 + n * ch * bps, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true)
  data.setUint16(22, ch, true)
  data.setUint32(24, buf.sampleRate, true)
  data.setUint32(28, buf.sampleRate * ch * bps, true)
  data.setUint16(32, ch * bps, true)
  data.setUint16(34, 24, true)
  str(36, 'data')
  data.setUint32(40, n * ch * bps, true)
  const chans = Array.from({ length: ch }, (_, c) => buf.getChannelData(c))
  let o = 44
  for (let i = 0; i < n; i++)
    for (let c = 0; c < ch; c++) {
      const v = Math.round(Math.max(-1, Math.min(1, chans[c][i])) * 8388607)
      data.setUint8(o, v & 255)
      data.setUint8(o + 1, (v >> 8) & 255)
      data.setUint8(o + 2, (v >> 16) & 255)
      o += 3
    }
  return new Blob([data.buffer], { type: 'audio/wav' })
}

/** Заголовок WAV PCM 24 бит для n отсчётов. */
export function wavHeader(n: number, ch: number, sr: number) {
  const bps = 3
  const d = new DataView(new ArrayBuffer(44))
  const str = (o: number, t: string) => [...t].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  d.setUint32(4, 36 + n * ch * bps, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  d.setUint32(16, 16, true)
  d.setUint16(20, 1, true)
  d.setUint16(22, ch, true)
  d.setUint32(24, sr, true)
  d.setUint32(28, sr * ch * bps, true)
  d.setUint16(32, ch * bps, true)
  d.setUint16(34, 24, true)
  str(36, 'data')
  d.setUint32(40, n * ch * bps, true)
  return new Uint8Array(d.buffer)
}

/** Стерео-кусок в PCM 24 бит с чередованием каналов. */
export function pcm24(L: Float32Array, R: Float32Array) {
  const out = new Uint8Array(L.length * 6)
  let o = 0
  for (let i = 0; i < L.length; i++)
    for (const v0 of [L[i], R[i]]) {
      const v = Math.round(Math.max(-1, Math.min(1, v0)) * 8388607)
      out[o] = v & 255
      out[o + 1] = (v >> 8) & 255
      out[o + 2] = (v >> 16) & 255
      o += 3
    }
  return out
}

/** Файл → Экспорт звука: микс проекта (или выделенного диапазона) в WAV 24 бит. */
export async function exportAudioWav() {
  const s = useEditor.getState()
  const range = s.timeSel ?? { start: 0, end: projectEnd() }
  if (range.end - range.start <= 0) return toast.error('Нечего экспортировать: таймлайн пуст')
  let loading: string | number | undefined
  try {
    const { save } = await import('@tauri-apps/plugin-dialog')
    const path = await save({ defaultPath: `${s.project.name || 'звук'}.wav`, filters: [{ name: 'WAV', extensions: ['wav'] }] })
    if (!path) return
    loading = toast.loading('Сведение звука в WAV…')
    // окнами по 30 с прямо в файл: заголовок, затем данные, в конце — настоящие размеры в заголовке
    const { invoke } = await import('@tauri-apps/api/core')
    const sr = s.project.sampleRate
    if ((range.end - range.start) * sr * 6 + 36 > 0xffffffff) throw new Error('Для WAV больше 4 ГБ выберите более короткий отрезок')
    await writeRender(path, async (temp) => {
      const put = (data: Uint8Array, offset: number, truncate = false) =>
        invoke('file_write_at', data, { headers: { 'x-path': encodeURIComponent(temp), 'x-offset': String(offset), ...(truncate ? { 'x-truncate': '1' } : {}) } })
      await put(wavHeader(0, 2, sr), 0, true)
      let samples = 0
      await mixAudioWindows(range.start, range.end, sr, new AbortController().signal, async (L, R) => {
        await put(pcm24(L, R), 44 + samples * 6)
        samples += L.length
      })
      await put(wavHeader(samples, 2, sr), 0)
    })
    toast.success('Звук сохранён', { description: path })
  } catch (e) {
    toast.error(`Экспорт звука: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    if (loading !== undefined) toast.dismiss(loading)
  }
}

// ---------------------------------------------------------------- SRT

const srtTime = (t: number) => {
  const ms = Math.max(0, Math.round(t * 1000))
  const p = (v: number, n = 2) => String(v).padStart(n, '0')
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`
}
const parseTime = (s: string) => {
  const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/)
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0').slice(0, 3) / 1000 : NaN
}

/** Разбор SRT: номер, «00:00:01,000 --> 00:00:03,500», текст (несколько строк), пустая строка. */
export function parseSrt(text: string): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = []
  for (const block of text.replace(/\r/g, '').replace(/^﻿/, '').split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim() !== '')
    const ti = lines.findIndex((l) => l.includes('-->'))
    if (ti < 0) continue
    const [a, b] = lines[ti].split('-->')
    const start = parseTime(a)
    const end = parseTime(b)
    const body = lines.slice(ti + 1).join('\n').replace(/<[^>]+>/g, '').trim()
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && body) out.push({ start, end, text: body })
  }
  return out
}

export function buildSrt(items: { start: number; end: number; text: string }[]) {
  return items.map((it, i) => `${i + 1}\n${srtTime(it.start)} --> ${srtTime(it.end)}\n${it.text}\n`).join('\n')
}

export async function importSrt() {
  const { open } = await import('@tauri-apps/plugin-dialog')
  const { invoke } = await import('@tauri-apps/api/core')
  const path = await open({ filters: [{ name: 'Субтитры SRT', extensions: ['srt'] }] })
  if (typeof path !== 'string') return
  try {
    const items = parseSrt(await invoke<string>('read_text', { path }))
    if (!items.length) return toast.error('В файле нет субтитров')
    placeSubtitles(items)
    toast.success(`Субтитры: ${items.length} шт. на новой дорожке`)
  } catch (e) {
    toast.error(`Импорт субтитров: ${(e as Error).message}`)
  }
}

/** Экспорт всех текстовых событий проекта (титры, субтитры) в SRT по времени таймлайна. */
export async function exportSrt() {
  const s = useEditor.getState()
  const items = s.doc.events
    .filter((e) => e.gen?.type === 'text' && e.gen.text.trim() && !e.mute)
    .sort((a, b) => a.start - b.start)
    .map((e) => ({ start: e.start, end: e.start + e.length, text: e.gen!.text.trim() }))
  if (!items.length) return toast.error('В проекте нет текстовых событий')
  const path = await saveBlob(new Blob([buildSrt(items)], { type: 'text/plain' }), `${s.project.name || 'субтитры'}.srt`, 'srt')
  if (path) toast.success(`Субтитры сохранены (${items.length})`, { description: path })
}
