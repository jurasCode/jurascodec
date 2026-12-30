import { describe,it,expect } from 'vitest'
import { eventBuffer, mapChannels, pitchFactor, transpose } from '@/engine/eventAudio'

const signal=(n:number,sr=48000,f=437.5)=>Float32Array.from({length:n},(_,i)=>.7*Math.sin(2*Math.PI*f*i/sr))
function frequency(s:Float32Array,sr:number){
  const crossings:number[]=[]
  for(let i=sr*.05;i<s.length-sr*.05;i++)if(s[i-1]<0&&s[i]>=0)crossings.push(i)
  return sr*(crossings.length-1)/(crossings.at(-1)!-crossings[0])
}
describe('Аудиособытие',()=>{
  it('не выделяет рабочий буфер при исходных параметрах',()=>{
    const raw={} as AudioBuffer
    expect(eventBuffer({} as BaseAudioContext,raw,{})).toBe(raw)
  })
  it('маршрутизирует левый и правый каналы без замены оригинала',()=>{
    const l=Float32Array.of(1,.5,-.5),r=Float32Array.of(0,-.5,-1)
    expect(mapChannels([l,r],'swap')).toEqual([r,l])
    expect(mapChannels([l,r],'left')).toEqual([l,l])
    expect(mapChannels([l,r],'right')).toEqual([r,r])
    expect(mapChannels([l],'right')).toEqual([l,l])
    expect([...mapChannels([l,r],'mono')[0]]).toEqual([.5,0,-.75])
    expect([...l]).toEqual([1,.5,-.5])
  })
  for(const pitch of [-12,-7,-1,1,7,12])it('сдвиг на '+pitch+' полутонов сохраняет длительность и фазу пары',()=>{
    const sr=48000,l=signal(sr),r=l.map(x=>-.5*x)
    const out=[new Float32Array(sr),new Float32Array(sr)]
    transpose([l,r],out,sr,pitchFactor({pitch}))
    const target=437.5*2**(pitch/12)
    expect(Math.abs(frequency(out[0],sr)/target-1)).toBeLessThan(.008)
    expect(out[0].length).toBe(l.length)
    expect(out[0].every((v,i)=>Number.isFinite(v)&&Math.abs(v*.5+out[1][i])<1e-6)).toBe(true)
  })
  it('компенсирует постоянную скорость и позволяет дополнительный сдвиг',()=>{
    expect(pitchFactor({preservePitch:true,rate:2})).toBe(.5)
    expect(pitchFactor({preservePitch:true,rate:.5,pitch:-12})).toBe(1)
    expect(pitchFactor({rate:2,pitch:12})).toBe(2)
  })
  it('безопасен на очень коротких срезах, в тишине и при одном пустом канале',()=>{
    for(const n of [1,8,16,128,1000,11203])for(const ratio of [.1,.45,1.05,2,4,8]){
      const silence=new Float32Array(n)
      const out=[new Float32Array(n),new Float32Array(n)]
      transpose([silence,signal(n,44100)],out,44100,ratio)
      expect(out[0].every(v=>v===0)).toBe(true)
      expect(out[1].every(Number.isFinite)).toBe(true)
    }
  })
})


it('разные сигналы левого и правого каналов сохраняют высоту на удвоенной скорости',()=>{
  const sr=48000,frames=sr*2
  const out=[new Float32Array(frames),new Float32Array(frames)]
  transpose([signal(frames,sr,431),signal(frames,sr,329)],out,sr,.5)
  for(const [c,f] of [431,329].entries())expect(Math.abs(frequency(out[c],sr)*2-f)).toBeLessThan(1.5)
})
