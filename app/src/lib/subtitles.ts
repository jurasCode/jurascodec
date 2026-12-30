// Автосубтитры: речь выделенного клипа распознаётся на этом Mac (системный движок Apple, без интернета)
// и превращается в фразы на дорожке «Субтитры» в выбранном шаблоне.
import { toast } from 'sonner'
import { mediaById, placeSubtitles, rateOf, useEditor } from '@/store/editor'

export interface Word {
  w: string
  t: number
  d: number
}

/**
 * Слова → фразы для экрана: не длиннее maxChars на строку и 2 строк, не дольше maxDur; разрыв — на знаке
 * препинания или паузе дольше 0,6 с.
 */
export function wordsToPhrases(words: Word[], maxChars = 28, maxDur = 4): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = []
  let cur: Word[] = []
  const flush = () => {
    if (!cur.length) return
    const text = cur.map((x) => x.w).join(' ')
    // перенос на две строки по середине фразы, по границе слова
    let lines = text
    if (text.length > maxChars && cur.length > 1) {
      let best = 0
      let pos = 0
      for (let i = 0; i < cur.length - 1; i++) {
        pos += cur[i].w.length + 1
        if (Math.abs(pos - text.length / 2) < Math.abs(best - text.length / 2)) best = pos
      }
      lines = text.slice(0, best).trim() + '\n' + text.slice(best).trim()
    }
    out.push({ start: cur[0].t, end: cur[cur.length - 1].t + cur[cur.length - 1].d, text: lines })
    cur = []
  }
  for (const w of words) {
    if (cur.length) {
      const prev = cur[cur.length - 1]
      const len = cur.map((x) => x.w).join(' ').length + 1 + w.w.length
      const pause = w.t - (prev.t + prev.d) > 0.6
      const tooLong = len > maxChars * 2 || w.t + w.d - cur[0].t > maxDur
      if (pause || tooLong) flush()
    }
    cur.push(w)
    if (/[.!?…]$/.test(w.w)) flush()
  }
  flush()
  // фраза держится до начала следующей, если пауза короткая, — меньше мигания
  for (let i = 0; i < out.length - 1; i++) if (out[i + 1].start - out[i].end < 0.4) out[i].end = out[i + 1].start
  return out
}

/** Распознать речь выделенного клипа и поставить субтитры. */
export async function autoSubtitlesSelected(): Promise<string> {
  const s = useEditor.getState()
  const e = s.doc.events.find((x) => s.selectedIds.includes(x.id) && mediaById(x.mediaId)?.path && (x.kind === "audio" || mediaById(x.mediaId)?.hasAudio))
  const m = mediaById(e?.mediaId ?? null)
  if (!e || !m?.path) {
    toast.info('Выделите клип со звуком (видео или аудио из файла)')
    return 'нет клипа'
  }
  if (e.reverse || e.speedEnv?.length) return String(toast.info('Для субтитров уберите реверс и кривую скорости у клипа'))
  const t = toast.loading('Распознавание речи…')
  try {
    const { invoke } = await import('@tauri-apps/api/core')
    const raw = await invoke<string>('jc_transcribe', { path: m.path, from: e.offset, dur: e.length * rateOf(e), locale: 'ru-RU' })
    const res = JSON.parse(raw) as { words: Word[]; text: string }
    toast.dismiss(t)
    const current = useEditor.getState()
    if (s.sessionId !== current.sessionId || !current.doc.events.includes(e) || mediaById(e.mediaId)?.path !== m.path) {
      toast.info('Клип изменился во время распознавания. Запустите распознавание ещё раз.')
      return 'клип изменился'
    }
    if (!res.words.length) return String(toast.info('Речь не найдена'))
    // время слов — от начала куска исходника → на таймлайн
    const words = res.words.map((w) => ({ ...w, t: e.start + w.t / rateOf(e), d: w.d / rateOf(e) })).filter((w) => w.t < e.start + e.length)
    const phrases = wordsToPhrases(words)
    placeSubtitles(phrases, { start: e.start, end: e.start + e.length })
    toast.success(`Субтитры: ${phrases.length} фраз`, { description: res.text.slice(0, 120) })
    return 'ok'
  } catch (err) {
    toast.dismiss(t)
    toast.error(`Субтитры: ${String(err)}`)
    return String(err)
  }
}
