import { describe, expect, it } from 'vitest'
import { gradeLut, GRADE_PRESETS, GRADE_N } from '@/lib/grade'
import { lutSample } from '@/lib/curves'

const at = (params: Record<string, number | string>, rgb: number[], amount = 1) => {
  const o = [0, 0, 0]
  lutSample(gradeLut({ params, amount }), rgb[0], rgb[1], rgb[2], o)
  return o
}

describe('цветокоррекция (grade)', () => {
  it('без настроек — тождественная таблица', () => {
    const l = gradeLut({ params: {}, amount: 1 })
    expect(l.n).toBe(GRADE_N)
    let worst = 0
    for (let i = 0; i < l.data.length; i += 3) {
      const k = i / 3
      const r = (k % GRADE_N) / (GRADE_N - 1)
      worst = Math.max(worst, Math.abs(l.data[i] - r))
    }
    expect(worst).toBeLessThan(1e-6)
  })
  it('насыщенность 0 даёт серый, сила 0 — исходник', () => {
    const g = at({ sat: 0 }, [0.8, 0.2, 0.1])
    expect(Math.abs(g[0] - g[1])).toBeLessThan(0.01)
    const z = at({ sat: 0 }, [0.8, 0.2, 0.1], 0)
    expect(z[0]).toBeCloseTo(0.8, 2)
  })
  it('S-Log3 и Apple Log: 18 % серого → средний серый на экране', () => {
    const s = at({ input: 'slog3' }, [420 / 1023, 420 / 1023, 420 / 1023])
    const a = at({ input: 'applelog' }, [0.4884, 0.4884, 0.4884])
    for (const v of [s[0], a[0]]) {
      expect(v).toBeGreaterThan(0.38)
      expect(v).toBeLessThan(0.5)
    }
  })
  it('все пресеты дают цвета в пределах 0..1', () => {
    for (const p of GRADE_PRESETS) {
      const l = gradeLut({ params: p.p as Record<string, number | string>, amount: 1 })
      expect(l.data.every((v) => v >= 0 && v <= 1 && isFinite(v))).toBe(true)
    }
  })
})
