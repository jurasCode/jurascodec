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
