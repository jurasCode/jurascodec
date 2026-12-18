// Запись голоса с микрофона на таймлайн (как в VEGAS: ⌘R). Пишет нативный jcenc в WAV 24 бит
// в «Фильмы/JurasCodec/Голос»; проект при этом играет с курсора, по остановке клип встаёт на дорожку.
import { create } from 'zustand'
import { toast } from 'sonner'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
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
let busy = false
let recordingSession = -1

const stamp = () => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `Голос ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}.wav`
}

export async function startRecording() {
  if (busy || useVoice.getState().rec) return
  busy = true
  const s = useEditor.getState()
  const t0 = s.cursor
  recordingSession = s.sessionId
  let started = false
  try {
    await player.prepareRecording()
    if (useEditor.getState().sessionId !== recordingSession) return
    unlisten = await listen<number>('rec-level', (e) => useVoice.setState((v) => ({ level: e.payload, peaks: v.rec ? [...v.peaks, e.payload] : v.peaks })))
    recPath = await invoke<string>('jc_record_start', { name: stamp() })
    started = true
    const current = useEditor.getState()
    if (current.sessionId !== recordingSession || current.playing || current.cursor !== t0) throw new Error('Проект или позиция изменились')
    const sel = current.doc.tracks.find((t) => t.id === s.selectedTrackId && t.kind === 'audio')
    const trackId = sel?.id ?? insertTrack('audio').id
    useVoice.setState({ rec: true, t0, trackId, level: 0, peaks: [] })
    player.playRecording(t0)
  } catch (err) {
    if (started) await invoke('jc_record_stop').catch(() => {})
    useVoice.setState({ rec: false, level: 0, peaks: [] })
    unlisten?.()
    unlisten = null
    toast.error(`Запись: ${String(err)}`)
  } finally {
    busy = false
  }
}

let recPath = ''

export async function stopRecording() {
  const v = useVoice.getState()
  if (!v.rec || busy) return
  busy = true
  try {
    if (useEditor.getState().playing) player.stop()
    const dur = await invoke<number>('jc_record_stop')
    if (dur < 0.1) return void toast.info('Запись пустая')
    if (useEditor.getState().sessionId !== recordingSession) return void toast.info('Запись сохранена', { description: recPath })
    const [id] = await importPaths([recPath])
    if (id && useEditor.getState().sessionId === recordingSession) {
      placeMedia(id, v.t0, v.trackId)
      toast.success(`Голос записан: ${dur.toFixed(1)} с`, { description: recPath })
    }
  } catch (err) {
    toast.error(`Запись: ${String(err)}`)
  } finally {
    unlisten?.()
    unlisten = null
    useVoice.setState({ rec: false, level: 0, peaks: [] })
    busy = false
  }
}

// Пробел, пауза и смена проекта также должны закрывать микрофон.
useEditor.subscribe((s, prev) => {
  if (prev.playing && !s.playing && useVoice.getState().rec) void stopRecording()
})

export const toggleRecording = () => (useVoice.getState().rec ? stopRecording() : startRecording())
