import { describe, expect, it } from 'vitest'
import { curveTable, curvesTables, lutSample, parseCube, DEFAULT_CURVES } from '@/lib/curves'

describe('кривые', () => {
  it('прямая кривая не меняет цвет', () => {
    const t = curvesTables(DEFAULT_CURVES, 1)
    for (const ch of t) for (let i = 0; i < 256; i += 17) expect(ch[i]).toBe(i)
  })
  it('S-кривая монотонна и проходит через точки', () => {
    const t = curveTable([[0, 0], [0.25, 0.15], [0.75, 0.85], [1, 1]])
    for (let i = 1; i < 256; i++) expect(t[i]).toBeGreaterThanOrEqual(t[i - 1])
    expect(t[Math.round(0.25 * 255)]).toBeCloseTo(0.15, 1)
  })
})

describe('3D LUT', () => {
  const cube = ['TITLE "test"', 'LUT_3D_SIZE 2']
  // инверсия цвета: на выходе 1 − вход
  for (let b = 0; b < 2; b++) for (let g = 0; g < 2; g++) for (let r = 0; r < 2; r++) cube.push(`${1 - r} ${1 - g} ${1 - b}`)
  it('разбор и трилинейная интерполяция', () => {
    const l = parseCube(cube.join('\n'))
    expect(l.n).toBe(2)
    const out = [0, 0, 0]
    lutSample(l, 0.2, 0.5, 0.9, out)
    expect(out[0]).toBeCloseTo(0.8)
    expect(out[1]).toBeCloseTo(0.5)
    expect(out[2]).toBeCloseTo(0.1)
  })
  it('битый файл — понятная ошибка', () => {
    expect(() => parseCube('LUT_3D_SIZE 33\n0 0 0')).toThrow(/повреждён/)
  })
})

describe('цветовые колёса', () => {
  it('нейтральные колёса не меняют цвет', async () => {
    const { wheelsTables } = await import('@/lib/curves')
    const t = wheelsTables(() => 0, 1)
    for (const ch of t) for (let i = 0; i < 256; i += 15) expect(ch[i]).toBe(i)
  })
  it('света к красному поднимают красный и опускают синий', async () => {
    const { wheelsTables } = await import('@/lib/curves')
    const t = wheelsTables((k) => (k === 'gainX' ? 1 : 0), 1)
    expect(t[0][200]).toBeGreaterThan(200)
    expect(t[2][200]).toBeLessThan(200)
  })
})

describe('анимация титров', () => {
  it('появление и исчезновение', async () => {
    const { titleAnimProgress } = await import('@/lib/titles')
    const st = { anim: 'fade' as const, animDur: 1, animOut: true }
    expect(titleAnimProgress(st, 0, 5)).toBe(0)
    expect(titleAnimProgress(st, 0.5, 5)).toBeCloseTo(0.5)
    expect(titleAnimProgress(st, 2.5, 5)).toBe(1)
    expect(titleAnimProgress(st, 4.75, 5)).toBeCloseTo(0.25)
    expect(titleAnimProgress({ anim: 'none' }, 0, 5)).toBe(1)
  })
})
