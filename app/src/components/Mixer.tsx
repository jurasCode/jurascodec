import { memo, useEffect, useRef } from 'react'
import { AudioLines, Plus, SlidersVertical } from 'lucide-react'
import { player } from '@/engine/player'
import { HistorySlider } from '@/components/HistorySlider'
import { BusStrips } from '@/components/BusStrips'
import { levelText } from '@/lib/eventControls'
import { commit, insertTrack, updateTrack, useEditor } from '@/store/editor'
import type { Track } from '@/store/types'

function Peak({id}:{id:string}){
  const fill=useRef<HTMLSpanElement>(null)
  const playing=useEditor(s=>s.playing)
  useEffect(()=>{
    const el=fill.current
    if(!playing||!el)return
    let peak=0
    const idTimer=window.setInterval(()=>{
      if(document.hidden)return
      peak=Math.max(peak*.86,player.trackPeak(id))
      el.style.transform='scaleY('+Math.min(1,Math.max(0,(20*Math.log10(Math.max(.001,peak))+60)/66))+')'
      el.style.backgroundColor=peak>=1?'#ee726a':peak>.65?'#edc16e':'#55d5a5'
    },40)
    return ()=>{clearInterval(idTimer);el.style.transform='scaleY(0)';player.releaseMeter(id)}
  },[playing,id])
  return <div className="relative w-2 overflow-hidden rounded-sm bg-black/50"><span ref={fill} className="absolute inset-0 origin-bottom" style={{transform:'scaleY(0)'}}/></div>
}

const Channel=memo(function Channel({track:t,index}:{track:Track;index:number}){
  const selected=useEditor(s=>s.selectedTrackId===t.id)
  const buses=useEditor(s=>s.doc.buses)
  const update=(patch:Partial<Track>,label?:string)=>updateTrack(t.id,patch,label)
  return <div className="jc-channel" style={{borderTopColor:t.color}} data-channel={t.id} data-selected={selected||undefined}
    onPointerDown={()=>useEditor.setState({selectedTrackId:t.id})}>
    <strong className="w-full truncate text-center" title={t.name}>{t.name||'Аудио '+index}</strong>
    <div className="flex items-center gap-1">
      <button title="Заглушить" aria-pressed={t.mute} onClick={()=>update({mute:!t.mute},'Заглушить дорожку')}>M</button>
      <button title="Соло" aria-pressed={t.solo} onClick={()=>update({solo:!t.solo},'Соло')}>S</button>
      <button title="Эффекты" aria-pressed={!!t.afx?.length} onClick={()=>useEditor.setState({afxTarget:t.id})}>FX</button>
    </div>
    <div className="flex w-full items-center gap-1" title="Панорама">
      <span>Л</span><HistorySlider historyLabel="Панорама" min={-1} max={1} value={[t.pan]} step={.01}
        onValueChange={([pan])=>update({pan})} onDoubleClick={()=>update({pan:0},'Панорама по центру')}/><span>П</span>
    </div>
    <div className="flex min-h-0 flex-1 items-stretch justify-center gap-3">
      <HistorySlider historyLabel="Громкость канала" orientation="vertical" min={0} max={1} step={.001}
        value={[(t.level/2)**(1/3.8)]} onValueChange={([p])=>update({level:2*p**3.8})} onDoubleClick={()=>update({level:1},'Громкость 0 дБ')}
        className="w-5 data-vertical:min-h-0" />
      <Peak id={t.id}/>
    </div>
    <span className="font-tc text-[11px] text-sky-200">{levelText(t.level,true)}</span>
    <select aria-label={'Выход дорожки '+index} className="w-full rounded bg-black/30 py-1" value={t.busId??''} onChange={ev=>update({busId:ev.target.value||null},'Маршрут дорожки')}>
      <option value="">Мастер</option>
      {buses?.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
    </select>
  </div>
})

export function Mixer(){
  const tracks=useEditor(s=>s.doc.tracks)
  const channels=tracks.filter(t=>t.kind==='audio')
  return <div className="flex h-full flex-col bg-[#1a1d22]">
    <div className="flex h-9 shrink-0 items-center gap-2 border-b px-2 text-[11px]">
      <SlidersVertical size={14} className="text-sky-300"/><strong className="font-medium">Микшер</strong>
      <button className="flex items-center gap-1 rounded px-1.5 py-1 hover:bg-white/10" onClick={()=>insertTrack('audio')}><Plus size={12}/> Канал</button>
      <button className="ml-auto shrink-0 text-muted-foreground enabled:hover:text-white disabled:opacity-40"
        disabled={!channels.some(t=>t.solo)} onClick={()=>commit('Выключить соло',d=>({...d,tracks:d.tracks.map(t=>t.kind==='audio'?{...t,solo:false}:t)}))}>Сбросить соло</button>
    </div>
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="flex h-full min-h-[222px] w-max min-w-full gap-1.5 p-2">
        {channels.map((t,i)=><Channel key={t.id} track={t} index={i+1}/>)}
        {!channels.length&&<button className="flex w-28 flex-col items-center justify-center gap-1 rounded border border-dashed text-[11px] text-muted-foreground" onClick={()=>insertTrack('audio')}><AudioLines size={17}/>Добавить звук</button>}
        <BusStrips/>
      </div>
    </div>
  </div>
}
