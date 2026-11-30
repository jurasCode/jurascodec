import { describe, expect, it } from 'vitest'
import { measureLoudness } from '@/lib/loudness'

const sine = (amp: number, f: number, fs: number, sec: number) => {
  const x = new Float32Array(fs * sec)
  for (let i = 0; i < x.length; i++) x[i] = amp * Math.sin((2 * Math.PI * f * i) / fs)
  return x
}

describe('громкость BS.1770', () => {
  it('синус 997 Гц 0 dBFS в обоих каналах ≈ 0 LUFS (эталон стандарта для стерео)', () => {
    const x = sine(1, 997, 48000, 5)
    const r = measureLoudness([x, x], 48000)
    expect(r.integrated).toBeCloseTo(0, 0)
    expect(r.peak).toBeCloseTo(0, 1)
  })
  it('−20 дБ по амплитуде → на 20 LU тише, тишина отсекается порогом', () => {
    const fs = 44100
    const loud = sine(0.1, 997, fs, 4)
    const both = new Float32Array(loud.length + fs * 4)
    both.set(loud) // вторая половина — тишина, она не должна занижать результат
    const r = measureLoudness([both, both], fs)
    expect(r.integrated).toBeCloseTo(-20, 0)
  })
})

describe('громкость по окнам', () => {
  it('LoudnessMeter по кускам совпадает с измерением целиком', async () => {
    const { LoudnessMeter } = await import('@/lib/loudness')
    const fs = 48000
    const x = new Float32Array(fs * 70)
    for (let i = 0; i < x.length; i++) x[i] = (i < fs * 40 ? 0.3 : 0.05) * Math.sin((2 * Math.PI * 440 * i) / fs)
    const whole = measureLoudness([x, x], fs)
    const m = new LoudnessMeter()
    for (let s = 0; s < x.length; s += fs * 30) m.push([x.subarray(s, s + fs * 30), x.subarray(s, s + fs * 30)], fs)
    expect(m.result().integrated).toBeCloseTo(whole.integrated, 1)
    expect(m.result().peak).toBeCloseTo(whole.peak, 3)
  })
})

describe('WAV по частям', () => {
  it('заголовок и PCM 24 бит', async () => {
    const { wavHeader, pcm24 } = await import('@/lib/exchange')
    const h = new DataView(wavHeader(1000, 2, 48000).buffer)
    expect(h.getUint32(40, true)).toBe(6000)
    expect(h.getUint16(34, true)).toBe(24)
    const p = pcm24(new Float32Array([1, -1]), new Float32Array([0, 0.5]))
    expect(p.length).toBe(12)
    expect([p[0], p[1], p[2]]).toEqual([255, 255, 127]) // +1 → 8388607
  })
})
