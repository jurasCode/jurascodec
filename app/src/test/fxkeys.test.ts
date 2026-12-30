import { describe, expect, it } from 'vitest'
import { addFxKey, fxAt, moveFxKey, fxPath, removeFxKey, setFxValue } from '@/lib/fxkeys'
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

describe('шкала FX',()=>{
  const keys=[{t:-1,amount:0,params:{mode:'a'}},{t:1,amount:8,params:{mode:'b'}},{t:3,amount:2,params:{mode:'c'}}]
  const f={...blur,keys}
  it('в точке смены строкового параметра берётся уже новый ключ',()=>{
    expect(fxAt(f,.999).params!.mode).toBe('a')
    expect(fxAt(f,1).params!.mode).toBe('b')
    expect(fxAt(f,1-1e-14).params!.mode).toBe('b')
  })
  it('ограничивает перенос соседями и границами события, оставляет параметры',()=>{
    const result=moveFxKey(f,1,7,5,30)
    expect(result.keys![1]).toEqual({...keys[1],t:89/30})
    expect(result.keys![0]).toBe(keys[0])
    expect(moveFxKey(f,1,-1,5,30).keys![1].t).toBe(0)
    expect(moveFxKey(f,1,4,1.53,30).keys![1].t).toBe(45/30)
    expect(f.keys[1].t).toBe(1)
  })
  it('сдвигает с привязкой к частоте проекта, без пустых отмен',()=>{
    expect(moveFxKey(f,1,1.001,4,25)).toBe(f)
    expect(moveFxKey(f,1,1.022,4,25).keys![1].t).toBe(1.04)
    expect(moveFxKey(f,1,1.05,4,29.97).keys![1].t).toBe(31/29.97)
  })
  it('не удаляет оба ключа после сжатия времени',()=>{
    const close={...f,keys:[keys[1],{...keys[2],t:1.002}]}
    expect(removeFxKey(close,1,.01).keys).toEqual([close.keys[1]])
    expect(removeFxKey(close,1.002,.01).keys).toEqual([close.keys[0]])
    expect(setFxValue(close,1.002,{amount:1},.01).keys?.map(k=>k.amount)).toEqual([8,1])
  })
  it('строит график с ключами до начала и за концом клипа',()=>{
    expect(fxPath(f,2,0,40)).toMatch(/^M-500 17H-500C.+H1500$/)
    expect(fxPath(blur,2,0,40)).toBe('M0 17H1000')
  })
})
