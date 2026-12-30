import { useEffect, useState } from 'react'
import { useGroupRef, type Layout } from 'react-resizable-panels'
import { toast } from 'sonner'
import { getSetting, setSetting } from '@/lib/settings'
import { layoutPreset, normalizeWorkspace, readWorkspaces, type SavedWorkspace, type LayoutName } from '@/lib/workspace'
import { useEditor } from '@/store/editor'

const remember = (axis:'horizontal'|'vertical') => (layout:Layout,meta:{isUserInteraction:boolean}) => {
  if(meta.isUserInteraction)setSetting('layout',{...getSetting('layout'),[axis]:layout})
}
const verticalChanged=remember('vertical')
const horizontalChanged=remember('horizontal')

export function useWorkspace(){
  const vertical=useGroupRef()
  const horizontal=useGroupRef()
  const [initial]=useState(()=>normalizeWorkspace(getSetting('layout')))
  const [profiles,setProfiles]=useState(()=>readWorkspaces(getSetting('workspaces')))
  const [manager,open]=useState<number|null>(null)
  function save(slot:number,name:string){
    const others=profiles.filter(item=>item.slot!==slot)
    if(name.trim()&&vertical.current&&horizontal.current)others.push({
      slot,name,tab:useEditor.getState().dockTab,vertical:vertical.current.getLayout(),horizontal:horizontal.current.getLayout(),
    })
    const next=readWorkspaces(others)
    setSetting('workspaces',next)
    setProfiles(next)
    open(null)
    toast.success(name?'Раскладка сохранена':'Раскладка удалена')
  }
  useEffect(()=>{
    function change(e:Event) {
      const mode=(e as CustomEvent<LayoutName>).detail
      if(!vertical.current || !horizontal.current)return
      if(mode==='manage')return open(profiles.find(p=>p)?.slot??1)
      let saved:SavedWorkspace|undefined
      if(mode.startsWith('slot')){
        const slot=Number(mode.slice(4))
        saved=profiles.find(p=>p.slot===slot)
        if(!saved)return open(slot)
      }
      if(mode==='save'){
        setSetting('savedLayout',{vertical:vertical.current.getLayout(),horizontal:horizontal.current.getLayout()})
        toast.success('Размеры панелей сохранены')
        return
      }
      const layout=saved?normalizeWorkspace(saved):mode==='restore'? normalizeWorkspace(getSetting('savedLayout')):layoutPreset(mode,window.innerWidth)
      if(!layout.vertical || !layout.horizontal) {
        toast.info('Сначала сохраните свою раскладку панелей')
        return
      }
      const v=vertical.current.setLayout(layout.vertical)
      const h=horizontal.current.setLayout(layout.horizontal)
      if(saved)useEditor.setState({dockTab:saved.tab})
      if(mode==='mix')useEditor.setState({dockTab:'mixer'})
      if(mode==='default')useEditor.setState({dockTab:'media'})
      setSetting('layout',{vertical:v,horizontal:h})
    }
    window.addEventListener('jc:layout',change)
    return ()=>window.removeEventListener('jc:layout',change)
  },[vertical,horizontal,profiles])
  return {
    manager,profiles,save,close:()=>open(null),
    vertical:{groupRef:vertical,defaultLayout:initial.vertical,onLayoutChanged:verticalChanged},
    horizontal:{groupRef:horizontal,defaultLayout:initial.horizontal,onLayoutChanged:horizontalChanged},
  }
}
