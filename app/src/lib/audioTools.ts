import { toast } from 'sonner'
import { mixAudio } from '@/engine/export'
import { measureLoudness } from '@/lib/loudness'
import { mediaById, projectEnd, rateOf, updateEvents, useEditor } from '@/store/editor'

const TARGET = -14 // YouTube, Spotify, соцсети

/** Анализ громкости микса (выделение или весь проект) и приведение к −14 LUFS мастер-фейдером. */
export async function analyzeLoudness() {
  const s = useEditor.getState()
  const range = s.timeSel ?? { start: 0, end: projectEnd() }
  if (range.end - range.start <= 0.5) return toast.info('Слишком короткий фрагмент для измерения')
  const t = toast.loading('Измерение громкости…')
  try {
    const buf = await mixAudio(range.start, range.end, s.project.sampleRate, new AbortController().signal)
    toast.dismiss(t)
    if (!buf) return toast.info('В проекте нет звука')
    const ch = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i))
    const r = measureLoudness(ch, buf.sampleRate)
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
                const g = Math.min(4, useEditor.getState().masterLevel * Math.pow(10, delta / 20))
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

/** Нормализация выделенных событий: громкость события — так, чтобы его пик был −1 dBFS. */
export function normalizeSelected() {
  const s = useEditor.getState()
  const evs = s.doc.events.filter((e) => s.selectedIds.includes(e.id) && e.kind === 'audio')
  const levels = new Map<string, number>()
  for (const e of evs) {
    const m = mediaById(e.mediaId)
    if (!m?.peaks || !m.peaksRate) continue
    const a = Math.floor(e.offset * m.peaksRate)
    const b = Math.min(m.peaks.length, Math.ceil((e.offset + e.length * rateOf(e)) * m.peaksRate))
    let peak = 0
    for (let i = a; i < b; i++) peak = Math.max(peak, m.peaks[i])
    if (peak > 1e-4) levels.set(e.id, Math.min(8, Math.pow(10, -1 / 20) / peak))
  }
  if (!levels.size) return toast.info('Выделите аудиособытия')
  updateEvents([...levels.keys()], (e) => ({ ...e, level: levels.get(e.id)! }), 'Нормализация')
  toast.success(`Нормализовано: ${levels.size} соб. (пик −1 dBFS)`)
}
