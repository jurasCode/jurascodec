// Запись голоса с микрофона на таймлайн (как в VEGAS: ⌘R). Пишет нативный jcenc в WAV 24 бит
// в «Фильмы/JurasCodec/Голос»; проект при этом играет с курсора, по остановке клип встаёт на дорожку.
import { create } from 'zustand'
import { toast } from 'sonner'
import { player } from '@/engine/player'
import { importPaths } from '@/engine/media'
import { insertTrack, placeMedia, useEditor } from '@/store/editor'

interface VoiceState {
  rec: boolean
  level: number
  /** пики записи по 50 мс — живая волна на дорожке */
  peaks: number[]
  t0: number
  trackId: string | null
}
export const useVoice = create<VoiceState>(() => ({ rec: false, level: 0, peaks: [], t0: 0, trackId: null }))

let unlisten: (() => void) | null = null

const stamp = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `Голос ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.wav`
}

export async function startRecording() {
  if (useVoice.getState().rec) return
  const s = useEditor.getState()
  // дорожка: выбранная аудиодорожка, иначе новая
  const sel = s.doc.tracks.find((t) => t.id === s.selectedTrackId && t.kind === 'audio')
  const trackId = sel?.id ?? insertTrack('audio').id
  const { invoke } = await import('@tauri-apps/api/core')
  const { listen } = await import('@tauri-apps/api/event')
  try {
    if (s.playing) player.stop()
    const t0 = useEditor.getState().cursor
    unlisten = await listen<number>('rec-level', (e) => useVoice.setState((v) => ({ level: e.payload, peaks: v.rec ? [...v.peaks, e.payload] : v.peaks })))
    const path = await invoke<string>('jc_record_start', { name: stamp() })
    useVoice.setState({ rec: true, t0, trackId, level: 0, peaks: [] })
    recPath = path
    player.play()
  } catch (err) {
    unlisten?.()
    unlisten = null
    toast.error(`Запись: ${String(err)}`)
  }
}

let recPath = ''

export async function stopRecording() {
  const v = useVoice.getState()
  if (!v.rec) return
  const { invoke } = await import('@tauri-apps/api/core')
  player.stop()
  try {
    const dur = await invoke<number>('jc_record_stop')
    if (dur < 0.1) return void toast.info('Запись пустая')
    const [id] = await importPaths([recPath])
    if (id) {
      placeMedia(id, v.t0, v.trackId)
      toast.success(`Голос записан: ${dur.toFixed(1)} с`, { description: recPath })
    }
  } catch (err) {
    toast.error(`Запись: ${String(err)}`)
  } finally {
    unlisten?.()
    unlisten = null
    useVoice.setState({ rec: false, level: 0, peaks: [] })
  }
}

export const toggleRecording = () => (useVoice.getState().rec ? stopRecording() : startRecording())
