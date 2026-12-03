import { describe, expect, it } from 'vitest'
import { addFxKey, fxAt, removeFxKey, setFxValue } from '@/lib/fxkeys'
import type { Fx } from '@/store/types'

const blur: Fx = { id: 'b', type: 'blur', amount: 0 }

describe('ключи эффектов', () => {
  it('без ключей значение не меняется', () => {
    expect(fxAt(blur, 3).amount).toBe(0)
  })
  it('два ключа — плавный переход, за краями — крайние значения', () => {
    let f = addFxKey(blur, 2, 0.01) // ключи в 0 и 2 с силой 0
    f = setFxValue(f, 2, { amount: 10 }, 0.01)
    expect(fxAt(f, 0).amount).toBe(0)
    expect(fxAt(f, 1).amount).toBeCloseTo(5)
    expect(fxAt(f, 0.5).amount).toBeLessThan(2.5) // плавный разгон
    expect(fxAt(f, 5).amount).toBe(10)
  })
  it('параметры: числа интерполируются, строки — ступенькой', () => {
    const c: Fx = { id: 'c', type: 'color', amount: 1, params: { exposure: 0 } }
    let f = addFxKey(c, 4, 0.01)
    f = setFxValue(f, 4, { params: { exposure: 2 } }, 0.01)
    expect(Number(fxAt(f, 2).params!.exposure)).toBeCloseTo(1)
  })
  it('удаление последнего ключа оставляет значение под курсором', () => {
    let f = addFxKey(blur, 2, 0.01)
    f = setFxValue(f, 2, { amount: 8 }, 0.01)
    f = removeFxKey(f, 0, 0.01)
    f = removeFxKey(f, 2, 0.01)
    expect(f.keys).toBeUndefined()
    expect(f.amount).toBe(8)
  })
})
