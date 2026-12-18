// Работа со временем и таймкодом. Внутри всё хранится в секундах (float),
// на экран выводится SMPTE-таймкод с учётом drop-frame для 29.97/59.94.

export const FPS_OPTIONS = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60] as const

export function isDropFrame(fps: number) {
  return Math.abs(fps - 29.97) < 0.01 || Math.abs(fps - 59.94) < 0.01
}

export function timeToFrame(t: number, fps: number) {
  return Math.floor(t * fps + 1e-6)
}

export function frameToTime(f: number, fps: number) {
  return f / fps
}

/** Квантует время к ближайшему кадру. */
export function quantize(t: number, fps: number) {
  return Math.round(t * fps) / fps
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

export function formatTimecode(t: number, fps: number) {
  let frame = Math.max(0, timeToFrame(t, fps))
  const nominal = Math.round(fps)
  const df = isDropFrame(fps)
  if (df) {
    const drop = Math.round(fps * 0.066666) // 2 для 29.97, 4 для 59.94
    const per10 = Math.round(fps * 600)
    const perMin = nominal * 60 - drop
    const d = Math.floor(frame / per10)
    const m = frame % per10
    frame += drop * 9 * d + (m > drop ? drop * Math.floor((m - drop) / perMin) : 0)
  }
  const ff = frame % nominal
  const ss = Math.floor(frame / nominal) % 60
  const mm = Math.floor(frame / (nominal * 60)) % 60
  const hh = Math.floor(frame / (nominal * 3600))
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}${df ? ';' : ':'}${pad(ff)}`
}

/** Короткая метка для линейки (без кадров, если шаг крупный). */
export function formatRuler(t: number, fps: number, withFrames: boolean) {
  if (withFrames) return formatTimecode(t, fps)
  const s = Math.round(t)
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}

/** Разбирает «чч:мм:сс;кк», «мм:сс» или секунды. */
export function parseTimecode(str: string, fps: number): number | null {
  const s = str.trim()
  if (!s) return null
  if (/^\d+([.,]\d+)?$/.test(s)) {
    const seconds = Number(s.replace(',', '.'))
    return Number.isFinite(seconds) ? seconds : null
  }
  if (!/^\d+(:\d+){1,2}([:;.]\d+)?$/.test(s)) return null
  const parts = s.split(/[:;.]/).map(Number)
  const withFrames = parts.length === 4 || /[;.]/.test(s)
  const ff = withFrames ? parts.pop()! : 0
  const ss = parts.pop()!
  const mm = parts.pop()!
  const hh = parts.pop() ?? 0
  const nominal = Math.round(fps)
  if (ss >= 60 || mm >= 60 || ff >= nominal || !Number.isSafeInteger(hh)) return null
  const minutes = hh * 60 + mm
  const seconds = minutes * 60 + ss
  if (!withFrames) return seconds
  // Обратное преобразование SMPTE: пропущенные номера кадров не занимают времени.
  const drop = isDropFrame(fps) ? Math.round(nominal / 15) : 0
  if (minutes % 10 && ss === 0 && ff < drop) return null
  return (seconds * nominal + ff - drop * (minutes - Math.floor(minutes / 10))) / fps
}
