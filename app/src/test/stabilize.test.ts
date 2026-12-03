import { describe, expect, it } from 'vitest'
import { smoothPath, stabilizationKeys } from '@/lib/stabilize'

describe('стабилизация', () => {
  it('сглаживание убирает дрожание, но сохраняет плавное движение', () => {
    const v = Array.from({ length: 60 }, (_, i) => i * 2 + (i % 2 ? 6 : -6))
    const s = smoothPath(v, 5)
    expect(Math.abs(s[30] - 60)).toBeLessThan(1.5)
  })
  it('ключи компенсируют дрожание и увеличивают кадр', () => {
    const n = 61
    const jit = (i: number) => 10 * Math.sin(i * 1.7)
    const data = { w: 1920, h: 1080, t: Array.from({ length: n }, (_, i) => i / 30), x: Array.from({ length: n }, (_, i) => jit(i)), y: Array.from({ length: n }, () => 0) }
    const keys = stabilizationKeys(data, { offset: 0, rate: 1 }, { W: 1920, H: 1080 })
    expect(keys).toHaveLength(n)
    expect(keys[0].scale!).toBeGreaterThan(1)
    // сдвиг противоположен дрожанию: после компенсации остаётся только сглаженная траектория
    const residual = keys.map((k, i) => jit(i) + k.x! * 1920)
    expect(Math.max(...residual.slice(10, 50).map(Math.abs))).toBeLessThan(3)
  })
})
