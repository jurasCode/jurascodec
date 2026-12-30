import { toast } from 'sonner'
import { mixAudioWindows } from '@/engine/export'
import { LoudnessMeter } from '@/lib/loudness'
import { mediaById, projectEnd, srcSpan, updateEvents, useEditor } from '@/store/editor'

const TARGET = -14 // YouTube, Spotify, соцсети

/** Анализ громкости микса (выделение или весь проект) и приведение к −14 LUFS мастер-фейдером. */
export async function analyzeLoudness() {
  const s = useEditor.getState()
  const range = s.timeSel ?? { start: 0, end: projectEnd() }
  if (range.end - range.start <= 0.5) return toast.info('Слишком короткий фрагмент для измерения')
  const t = toast.loading('Измерение громкости…')
  try {
    // окнами по 30 с: память не зависит от длины проекта
    const meter = new LoudnessMeter()
    await mixAudioWindows(range.start, range.end, s.project.sampleRate, new AbortController().signal, (L, R) => meter.push([L, R], s.project.sampleRate))
    toast.dismiss(t)
    const r = meter.result()
    if (!Number.isFinite(r.integrated)) return toast.info('Звук слишком тихий для измерения (ниже −70 LUFS)')
    const delta = TARGET - r.integrated
    const newPeak = r.peak + delta
    toast(`Громкость: ${r.integrated.toFixed(1)} LUFS, пик ${r.peak.toFixed(1)} dBFS`, {
      description:
        Math.abs(delta) < 0.5
          ? 'Уже около −14 LUFS — подходит для YouTube и соцсетей.'
          : `Для YouTube и соцсетей нужно −14 LUFS (${delta > 0 ? '+' : ''}${delta.toFixed(1)} дБ).${newPeak > -1 ? ' После усиления пики превысят −1 dBFS — добавьте лимитер на дорожки.' : ''}`,
      duration: 15000,
      action:
        Math.abs(delta) >= 0.5
          ? {
              label: 'Привести к −14',
              onClick: () => {
                const current = useEditor.getState()
                if (current.sessionId !== s.sessionId || current.doc !== s.doc || current.masterLevel !== s.masterLevel || current.masterMute !== s.masterMute) {
                  toast.info('Микс изменился. Измерьте громкость ещё раз.')
                  return
                }
                const g = Math.min(4, s.masterLevel * Math.pow(10, delta / 20))
                useEditor.setState({ masterLevel: g })
                toast.success(`Мастер: ${(20 * Math.log10(g)).toFixed(1)} дБ`)
              },
            }
          : undefined,
    })
    return r
  } catch (e) {
    toast.dismiss(t)
    toast.error(`Измерение громкости: ${(e as Error).message}`)
  }
}

/**
 * Нормализация выделенных событий: громкость события — так, чтобы его пик был −1 dBFS.
 * Пик меряется по полному звуку куска нативно (волна строится из 8 кГц и сглаживает резкие пики).
 */
export async function normalizeSelected() {
  const s = useEditor.getState()
  const evs = s.doc.events.filter((e) => s.selectedIds.includes(e.id) && e.kind === 'audio')
  if (!evs.length) return toast.info('Выделите аудиособытия')
  const { invoke } = await import('@tauri-apps/api/core')
  const levels = new Map<string, number>()
  for (const e of evs) {
    const m = mediaById(e.mediaId)
    let peak = 0
    if (m?.path) peak = await invoke<number>('jc_peak', { path: m.path, from: e.offset, dur: srcSpan(e) }).catch(() => 0)
    if (!peak && m?.peaks && m.peaksRate) {
      // без файла на диске — по волне, с запасом 1 дБ на сглаженные пики
      const a = Math.floor(e.offset * m.peaksRate)
      const b = Math.min(m.peaks.length, Math.ceil((e.offset + srcSpan(e)) * m.peaksRate))
      for (let i = a; i < b; i++) peak = Math.max(peak, m.peaks[i])
      peak *= Math.pow(10, 1 / 20)
    }
    if (peak > 1e-4) levels.set(e.id, Math.min(8, Math.pow(10, -1 / 20) / peak))
  }
  if (!levels.size) return toast.info('В выделенных событиях нет звука')
  const current = useEditor.getState()
  if (s.sessionId !== current.sessionId || evs.some((e) => !current.doc.events.includes(e))) return toast.info('Клипы изменились во время анализа. Повторите нормализацию.')
  updateEvents([...levels.keys()], (e) => ({ ...e, level: levels.get(e.id)! }), 'Нормализация')
  toast.success(`Нормализовано: ${levels.size} соб. (пик −1 dBFS)`)
}
