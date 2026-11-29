import { describe, expect, it } from 'vitest'
import { motionAt, moveGroupKey, removeGroupKey, setGroupKey } from '@/lib/automation'
import type { Keyframe } from '@/store/types'

describe('Pan/Crop: ключи по группам', () => {
  const kfs: Keyframe[] = [
    { t: 0, x: 0, y: 0, scale: 1 },
    { t: 2, scale: 2 },
    { t: 4, x: 0.5, y: 0 },
  ]
  it('каждый параметр интерполируется по своим ключам', () => {
    const m = motionAt(kfs, 2)
    expect(m.scale).toBe(2)
    expect(m.x).toBeCloseTo(0.25) // середина между ключами положения 0 и 4
    expect(motionAt(kfs, 4).scale).toBe(2)
  })
  it('старые ключи со всеми полями работают как раньше', () => {
    const old: Keyframe[] = [
      { t: 0, x: 0, y: 0, scale: 1, rotation: 0 },
      { t: 1, x: 1, y: 0, scale: 3, rotation: 90 },
    ]
    const m = motionAt(old, 0.5)
    expect(m.x).toBeCloseTo(0.5)
    expect(m.scale).toBeCloseTo(2)
    expect(m.cropL).toBe(0)
  })
  it('маска: фигура ступенчато, геометрия плавно', () => {
    const k: Keyframe[] = [
      { t: 0, mask: 'ellipse', maskW: 0.2 },
      { t: 2, maskW: 0.6 },
    ]
    expect(motionAt(k, 1).mask).toBe('ellipse')
    expect(motionAt(k, 1).maskW).toBeCloseTo(0.4)
  })
  it('добавление, удаление и перенос ключа группы', () => {
    let k = setGroupKey(kfs, 2, { x: 0.1, y: 0.1 }, 0.01)
    expect(k.find((x) => x.t === 2)).toMatchObject({ scale: 2, x: 0.1 })
    k = removeGroupKey(k, 2, 'scale', 0.01)
    expect(k.find((x) => x.t === 2)?.scale).toBeUndefined()
    k = removeGroupKey(k, 2, 'pos', 0.01)
    expect(k.some((x) => x.t === 2)).toBe(false)
    k = moveGroupKey(kfs, 2, 3, 'scale', 0.01)
    expect(k.find((x) => x.t === 3)?.scale).toBe(2)
  })
})
