import { describe, it, expect } from 'vitest'
import { layoutPreset, normalizeWorkspace } from '@/lib/workspace'

describe('Панели редактора',()=>{
  it('проверяет все проценты до передачи в библиотеку панелей',()=>{
    for(const mode of ['default','mix','timeline','monitor'] as const)for(const w of [1024,1440,1920,3840,6016]){
      const l=layoutPreset(mode,w)
      expect(normalizeWorkspace(l)).toEqual(l)
      expect(l.horizontal.preview*w/100).toBeGreaterThanOrEqual(290)
      expect(l.vertical.timeline+l.vertical.top).toBe(100)
    }
  })
  it('не применяет повреждённые или неполные раскладки',()=>{
    for(const top of [-2,0,1,55,NaN,Infinity,103]){
      expect(normalizeWorkspace({vertical:{top,timeline:38}}).vertical).toBeUndefined()
    }
    const l=normalizeWorkspace({vertical:{top:62,timeline:38,old:1},horizontal:{preview:100}})
    expect(l.vertical).toEqual({top:62,timeline:38})
    expect(l.horizontal).toBeUndefined()
  })
})
