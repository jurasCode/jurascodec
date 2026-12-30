import { quantize } from '@/lib/time'

export const MARKER_BAR_H = 21
export const TIME_RULER_H = 30
export const rulerHeight = (doc:{regions:unknown[]}) => (doc.regions.length ? 2 : 1) * MARKER_BAR_H + TIME_RULER_H

const STEPS = [1,2,5,10,15,30,60,120,300,600,900,1800,3600,7200]

export function rulerSteps(pps:number, fps:number) {
  const target = 102 / pps
  const frames = [1,2,3,5,6,10,12,15,20,24,30,45,50].find(n => n < fps && n / fps >= target)
  if (frames) {
    const count = [10,6,5,4,3,2,1].find(i => frames % i === 0 && frames / fps / i * pps >= 8) ?? 1
    return { major:frames/fps, minor:frames/fps/count, count, withFrames:true }
  }
  const major = STEPS.find(t => t >= target) ?? 7200
  const count = [10,6,5,4,3,2,1].find(i => major*pps/i >= 10 && major*fps >= i && (major <= 2 || major%i === 0)) ?? 1
  return { major, minor:major / count, count, withFrames:pps >= 102 }
}

/** Целочисленный индекс сохраняет деления на границе окна после прокрутки. */
export function rulerTicks(left:number, right:number, pps:number, fps:number) {
  const { minor, count, withFrames } = rulerSteps(pps, fps)
  const ticks = []
  const from = Math.max(0, Math.floor((left - 110) / pps / minor))
  const to = Math.ceil(right / pps / minor)
  for (let i=from; i<=to && i<from+4000; i++) {
    const t = quantize(i*minor,fps)
    ticks.push({ t, x:Math.round(t*pps), index:i, major:i%count===0, middle:(i*2)%count===0, withFrames })
  }
  return ticks
}
