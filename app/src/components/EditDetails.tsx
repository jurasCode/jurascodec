import { useMemo, useState } from 'react'
import { AudioLines, Captions, Check, FileDown, Film, Flag, Pencil, Replace, Search, SquareDashed, X } from 'lucide-react'
import { toast } from 'sonner'
import { editCsv, editKinds, editRows, replaceLabels, type EditKind, type EditRow } from '@/lib/editDetails'
import { formatTimecode } from '@/lib/time'
import { commit, expandGroups, setCursor, setTimeSel, useEditor } from '@/store/editor'
import { saveBlob } from '@/lib/saveFile'
import './details.css'

const icons={video:Film,audio:AudioLines,text:Captions,marker:Flag,region:SquareDashed}
function goTo(r:EditRow) {
  if (r.trackId) useEditor.setState({selectedIds:expandGroups([r.id]),selectedTrackId:r.trackId,focusedArea:'timeline'})
  if (r.kind==='region') setTimeSel(r.start,r.end)
  else setTimeSel(null)
  setCursor(r.start)
}
function properties(r:EditRow) {
  if (r.kind==='marker'||r.kind==='region') useEditor.setState({markerEdit:{kind:r.kind,id:r.id}})
  else useEditor.setState({eventPropsId:r.id})
}

async function exportList(rows:EditRow[]){
  const {project}=useEditor.getState()
  try {
    const data=new Blob([editCsv(rows,project.fps)],{type:'text/csv;charset=utf-8'})
    const path=await saveBlob(data,(project.name || 'Монтаж')+'.csv','csv')
    if(path) toast.success('Монтажный список сохранён',{description:path})
  } catch(e) { toast.error('Не удалось сохранить список',{description:String(e)}) }
}

const limit=100
export default function EditDetails(){
  const sessionId=useEditor(s=>s.sessionId)
  return <Details key={sessionId}/>
}
function Details(){
  const doc=useEditor(s=>s.doc)
  const fps=useEditor(s=>s.project.fps)
  const ids=useEditor(s=>s.selectedIds)
  const [query,search]=useState('')
  const [kind,filter]=useState('')
  const [track,chooseTrack]=useState('')
  const [page,setPage]=useState(0)
  const [replace,showReplace]=useState(false)
  const [value,setValue]=useState('')
  const [edit,setEdit]=useState<EditRow|null>(null)
  const [draft,setDraft]=useState('')
  const [chosen,setChosen]=useState('')
  const rows=useMemo(()=>editRows(doc),[doc])
  const selected=useMemo(()=>new Set(ids),[ids])
  const hasTrack=kind!=='marker'&&kind!=='region'
  const trackId=hasTrack&&doc.tracks.some(t=>t.id===track) ? track : ''
  const visible=useMemo(()=>rows.filter(r=>(!kind||r.kind===kind)&&(!trackId||r.trackId===trackId)&&
    (!query||r.label.toLowerCase().includes(query.toLowerCase()))),[rows,kind,trackId,query])
  const p=Math.min(page,Math.max(0,Math.ceil(visible.length/limit)-1))
  const textTracks=useMemo(()=>new Set(rows.filter(r=>r.kind==='text').map(r=>r.trackId)),[rows])
  const clear=()=>{setPage(0);setEdit(null)}
  const tc=(v:number)=>formatTimecode(v,fps)
  function apply(){
    if(!edit)return
    if(!rows.some(r=>r.id===edit.id&&r.kind===edit.kind&&r.label===edit.label)){
      toast.info('Строка изменилась. Выберите её заново.')
    }else commit('Правка текста в монтажном списке',d=>replaceLabels(d,[edit],'',draft))
    setEdit(null)
  }
  return <div className="jc-details">
    <div className="jd-bar">
      <label><Search size={13}/><input aria-label="Поиск по названию или тексту" type="search" placeholder="Найти в списке" value={query} onChange={e=>{search(e.target.value);clear()}}/></label>
      <select aria-label="Тип строки" value={kind} onChange={e=>{filter(e.target.value);chooseTrack('');clear()}}>
        <option value="">Все типы</option>
        {Object.keys(editKinds).map(k=><option key={k} value={k}>{editKinds[k as EditKind]}</option>)}
      </select>
      <button title="Найти и заменить" aria-label="Найти и заменить" aria-pressed={replace} onClick={()=>{showReplace(!replace);setEdit(null)}}><Replace size={15}/></button>
      <button title="Сохранить отфильтрованный список в CSV" aria-label="Сохранить CSV" disabled={!visible.length} onClick={()=>void exportList(visible)}><FileDown size={15}/></button>
    </div>
    {replace && <div className="jd-bar">
      <label><Replace size={13}/><input aria-label="Заменить на" placeholder="Заменить на" value={value} onChange={e=>setValue(e.target.value)}/></label>
      <button disabled={!query.trim()||!visible.length} onClick={()=>{
        if(!query.trim())return
        commit('Замена в монтажном списке',d=>replaceLabels(d,visible,query,value))
        clear()
      }}>Заменить все ({visible.length})</button>
    </div>}
    <div className="jd-bar">
      {hasTrack&&<select className="jd-track" aria-label="Фильтр по дорожке" value={trackId} onChange={e=>{chooseTrack(e.target.value);clear()}}>
        <option value="">Все дорожки</option>
        {doc.tracks.map((t,i)=>(!kind||t.kind===kind||(kind==='text'&&textTracks.has(t.id)))&&
          <option value={t.id} key={t.id}>{i+1} · {t.name||editKinds[t.kind]}</option>)}
      </select>}
      {kind==='text'&&(['srt','vtt'] as const).map(f=><button key={f} title="Экспорт активных титров выбранной дорожки целиком" onClick={()=>void import('@/lib/exchange').then(m=>m.exportCaptions(f,trackId))}>{f.toUpperCase()}</button>)}
      <small>{visible.length} из {rows.length}</small>
    </div>
    <div className="jd-list" key={p+':'+kind+':'+trackId+':'+query}>
      <div className="jd-line jd-head"><span>Название / текст</span><span>Начало</span><span>Конец</span></div>
      {visible.slice(p*limit,(p+1)*limit).map(r=>{
        const key=r.kind+':'+r.id
        const Icon=icons[r.kind]
        const current=r.trackId?selected.has(r.id):chosen===key
        return <div className="jd-line" key={key} data-active={current}>
          <button title={editKinds[r.kind]+' · '+(r.track||'')+'\n'+r.label} onClick={()=>{goTo(r);setChosen(r.trackId?'':key)}} onDoubleClick={()=>properties(r)}>
            <Icon size={13} color={r.color}/><span>{r.label||editKinds[r.kind]}</span>
            <time>{tc(r.start)}</time><time>{r.end==null?'—':tc(r.end)}</time>
          </button>
          <button aria-label={'Изменить текст · '+(r.label||editKinds[r.kind])} title="Изменить текст" onClick={()=>{setEdit(r);setDraft(r.label);showReplace(false)}}><Pencil size={12}/></button>
        </div>
      })}
      {!visible.length&&<p>{rows.length?'Совпадений нет':'Добавьте на шкалу клип или маркер'}</p>}
    </div>
    {visible.length>limit&&<div className="jd-bar"><button disabled={!p} onClick={()=>setPage(p-1)}>Назад</button>{p+1} / {Math.ceil(visible.length/limit)}<button disabled={(p+1)*limit>=visible.length} onClick={()=>setPage(p+1)}>Дальше</button></div>}
    {edit&&<div className="jd-bar">
      <textarea key={edit.kind+edit.id} autoFocus aria-label="Изменить надпись" rows={2} value={draft} onChange={e=>setDraft(e.target.value)}
        onKeyDown={e=>{if(e.key==='Escape')setEdit(null);else if((e.metaKey||e.ctrlKey)&&e.key==='Enter')apply()}}/>
      <button aria-label="Сохранить надпись" onClick={apply}><Check size={15}/></button>
      <button aria-label="Отменить ввод" onClick={()=>setEdit(null)}><X size={15}/></button>
    </div>}
  </div>
}
