export const MARKER_BAR_H = 16
export const TIME_RULER_H = 26
export const RULER_H = MARKER_BAR_H + TIME_RULER_H

const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]

/** Подобрать шаг делений: крупный ≥ 90 px. */
export function rulerSteps(pps: number, fps: number) {
  const frameSteps = [1, 2, 5, 10].map((n) => n / fps)
  const all = [...frameSteps, 0.5, ...STEPS]
  const major = all.find((s) => s * pps >= 90) ?? 7200
  const minorDiv = major < 1 ? 5 : major === 15 || major === 900 ? 3 : major % 5 === 0 || major === 1 ? 5 : 4
  return { major, minor: major / minorDiv }
}
