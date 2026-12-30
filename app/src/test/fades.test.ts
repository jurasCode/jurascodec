import { describe, expect, it } from 'vitest'
import { effectiveFades, videoFade } from '@/lib/fades'
import { trackEvents } from '@/lib/trackEvents'
import { makeEvent } from '@/store/editor'

const clip = (start:number, length = 5) => makeEvent({kind:'video', trackId:'v', start, length})

describe('переходы соседних клипов', () => {
  it('кроссфейд двух одинаковых кадров сохраняет яркость, включая обратный порядок создания клипов', () => {
    const a=clip(0), b=clip(3)
    const row=trackEvents([b,a],'v')
    expect(row).toEqual([a,b])
    for (let i=0;i<60;i++){
      const t=3+i/30
      const x=videoFade(a,row,true,t)[0], y=videoFade(b,row,true,t)[0]
      expect(y+x*(1-y)).toBeCloseTo(1,8)
      expect(y).toBeCloseTo(i/60,8)
    }
  })
  it('выключенный клип, другая дорожка, касание и вложенный интервал не порождают фейд', () => {
    const a=clip(0)
    const row=[a,{...clip(3),mute:true},{...clip(2),trackId:'other'},clip(5-1e-10),clip(1,2)]
    expect(effectiveFades(a,row)).toMatchObject({fadeIn:0,fadeOut:0})
  })
  it('после ручной настройки можно сделать фейд короче пересечения', () => {
    const a=clip(0),b={...clip(3),manualFadeIn:true,fadeIn:0.25}
    const row=[a,b]
    expect(effectiveFades(b,row).fadeIn).toBe(0.25)
    expect(effectiveFades(a,row).fadeOut).toBe(2)
    expect(videoFade(b,row,true,3.125)[0]).toBeCloseTo(0.5)
  })
  it('режим без автофейдов и явное затемнение остаются независимыми', () => {
    const a=clip(0),b=clip(3)
    a.fadeOut=1
    expect(videoFade(a,[a,b],false,4.5)[0]).toBeCloseTo(0.5)
    expect(effectiveFades(b,[a,b],false).fadeIn).toBe(0)
    a.fadeOutType='dip'
    expect(videoFade(a,[a,b],true,4)).toEqual([0.5,'dip'])
  })
})
