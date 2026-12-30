import type { DockTab } from '@/store/types'
import type { WorkspaceLayout } from './settings'

export interface SavedWorkspace extends WorkspaceLayout {
  name:string
  slot:number
  tab:DockTab
}

export const slots=Array.from({length:9},(_,i)=>i+1)
export function readWorkspaces(value:unknown):SavedWorkspace[]{
  if(!Array.isArray(value))return []
  const result:SavedWorkspace[]=[]
  for(const item of value){
    if(!item||!slots.includes(item.slot)||typeof item.name!=='string'||!item.name.trim())continue
    if(result.some(w=>w.slot===item.slot))continue
    const layout=normalizeWorkspace(item)
    if(!layout.vertical||!layout.horizontal)continue
    const tabs:DockTab[]=['media','mixer','trimmer','explorer','transitions','fx','generators','details','notes']
    result.push({...layout,name:item.name.trim().slice(0,40),slot:item.slot,tab:tabs.includes(item.tab)?item.tab:'media'})
  }
  return result.sort((a,b)=>a.slot-b.slot)
}

export type LayoutName = 'manage' | `slot${number}` | 'default' | 'monitor' | 'timeline' | 'mix' | 'save' | 'restore'
export function applyLayout(name:LayoutName) {
  window.dispatchEvent(new CustomEvent('jc:layout',{detail:name}))
}
export function normalizeLayout(value:unknown,keys:string[]) {
  if(!value||typeof value!=='object')return undefined
  const layout=value as Record<string,number>
  if(!keys.every(k=>Number.isFinite(layout[k]) && layout[k]>0 && layout[k]<100))return undefined
  if(Math.abs(keys.reduce((n,k)=>n+layout[k],0)-100)>.1)return undefined
  return Object.fromEntries(keys.map(k=>[k,layout[k]]))
}
export function normalizeWorkspace(l:WorkspaceLayout|undefined) {
  return {
    vertical:normalizeLayout(l?.vertical,['top','timeline']),
    horizontal:normalizeLayout(l?.horizontal,['dock','preview','master']),
  }
}
export function layoutPreset(name:LayoutName,width:number) {
  const top=name==='monitor'?71:name==='timeline'?30:name==='mix'?61:46
  const dock=name==='monitor'?20:name==='mix'?54:35
  const master=Math.min(13,Math.max(3,11600/Math.max(1,width)))
  return {vertical:{top,timeline:100-top},horizontal:{dock,preview:100-master-dock,master}}
}
