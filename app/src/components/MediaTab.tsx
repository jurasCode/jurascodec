import { memo, useMemo, useRef, useState } from 'react'
import { AudioLines, Bookmark, Film, Folder, FolderInput, FolderPlus, Image as ImageIcon, Import, Layers,
  LayoutGrid, List, Loader2, Plus, Search, Star, Trash2, TriangleAlert, X, type LucideIcon } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { ToolBtn } from '@/components/ToolBtn'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger } from '@/components/ui/context-menu'
import { dropProxy, makeProxy } from '@/lib/proxy'
import { openInTrimmer } from '@/lib/trimmer'
import { importDropped, pickAndImport } from '@/engine/media'
import { DND } from '@/lib/dnd'
import { formatTimecode } from '@/lib/time'
import { cn } from '@/lib/utils'
import { draggedMedia, emptyLibrary, entryDuration, libraryEntries, pruneLibrary, type LibraryEntry } from '@/lib/library'
import { editLibrary, placeSequence, removeProjectMedia, uid, useEditor } from '@/store/editor'
import './media.css'

const filters:[string,string,LucideIcon][]=[
  ['all','Все файлы',Layers],['video','Видео',Film],['audio','Аудио',AudioLines],['image','Изображения',ImageIcon],
  ['favorites','Избранное',Star],['ranges','Фрагменты',Bookmark],
]
function favorite(ids:string[], active:boolean){
  editLibrary('Избранное',l=>({...l,favorites:active?[...new Set([...l.favorites,...ids])]:l.favorites.filter(id=>!ids.includes(id))}))
}
function putIn(bin:string,ids:string[],add=true){
  if(!ids.length)return
  editLibrary(add?'Добавление в папку':'Удаление из папки', l=>({...l,bins:l.bins.map(b=>b.id!==bin?b:
    {...b,ids:add?[...new Set([...b.ids,...ids])]:b.ids.filter(id=>!ids.includes(id))})}))
}
function append(ids:string[]){
  const s=useEditor.getState()
  placeSequence(ids,s.cursor,s.selectedTrackId)
}

export function MediaTab(){
  const media=useEditor(s=>s.media)
  const lib=useEditor(s=>s.doc.library??emptyLibrary)
  const [filter,setFilter]=useState('all')
  const [sel,setSel]=useState<string[]>([])
  const [query,setQuery]=useState('')
  const [rows,setRows]=useState(false)
  const [order,setOrder]=useState('import')
  const [over,setOver]=useState('')
  const [editing,setEditing]=useState<{id:string;name:string}|null>(null)
  const anchor=useRef<string|null>(null)
  const entries=useMemo(()=>libraryEntries(media,lib),[media,lib])
  const folders=useMemo(()=>{
    const map=new Map<string,Set<string>>()
    for(const [key] of filters) map.set(key,new Set())
    for(const e of entries.values()){
      if(e.range) map.get('ranges')!.add(e.id)
      else map.get(e.item.kind)!.add(e.id)
      map.get('all')!.add(e.id)
    }
    map.set('favorites',new Set(lib.favorites))
    for(const b of lib.bins) map.set(b.id,new Set(b.ids))
    return map
  },[entries,lib])
  const active=folders.has(filter)?filter:'all'
  const bin=lib.bins.find(b=>b.id===active)
  const list=useMemo(()=>{
    const match=query.trim().toLocaleLowerCase()
    const result=Array.from(folders.get(active)!).flatMap(id=>{
      const e=entries.get(id)
      if(!e || match && !(e.name+' '+e.item.name).toLocaleLowerCase().includes(match))return []
      return [e]
    })
    if(order==='name') result.sort((a,b)=>a.name.localeCompare(b.name,'ru',{numeric:true}))
    if(order==='duration') result.sort((a,b)=>entryDuration(b)-entryDuration(a))
    return result
  },[active,query,order,folders,entries])
  const selected=new Set(sel)
  const ids=list.filter(e=>selected.has(e.id)).map(e=>e.id)
  const choose=(id:string)=>{setFilter(id);setSel([]);anchor.current=null}
  const create=(id:string,name:string)=>{
    const label=name.trim()
    setEditing(null)
    if(!label)return
    if(id==='new'){
      const b={id:uid(),name:label,ids}
      editLibrary('Создание папки',l=>({...l,bins:[...l.bins,b]}))
      choose(b.id)
      setQuery('')
    }else{
      editLibrary('Переименование',l=>({...l,bins:l.bins.map(b=>b.id===id?{...b,name:label}:b),ranges:l.ranges.map(r=>r.id===id?{...r,name:label}:r)}))
    }
  }
  const remove=(values:string[])=>{
    if(bin) return putIn(bin.id,values,false)
    const ranges=new Set(values.filter(id=>entries.get(id)?.range))
    const sources=values.filter(id=>!ranges.has(id))
    if(ranges.size)editLibrary('Удаление фрагментов',l=>pruneLibrary(l,ranges))
    if(sources.length){
      removeProjectMedia(sources)
      const left=useEditor.getState().media.filter(m=>sources.includes(m.id))
      if(left.length)toast.info('Используемые или загружаемые файлы остались в проекте · '+left.length)
    }
    setSel([])
  }
  const folder=(id:string,label:string,Icon:LucideIcon,custom=false)=>{
    const node=<button key={id} type="button" className="jc-media-filter" title={label} aria-pressed={active===id}
      data-over={over===id||undefined} onClick={()=>choose(id)}
      onDragOver={ev=>{if(custom||id==='favorites'){ev.preventDefault();setOver(id)}}}
      onDragLeave={()=>setOver('')}
      onDrop={ev=>{
        ev.preventDefault();setOver('')
        const clips=draggedMedia(ev.dataTransfer).filter(id=>entries.has(id))
        if(id==='favorites')favorite(clips,true)
        else if(custom)putIn(id,clips)
      }}>
      <Icon size={13}/><span className="truncate">{label}</span><small>{folders.get(id)?.size}</small>
    </button>
    if(!custom)return node
    return <ContextMenu key={id}><ContextMenuTrigger asChild>{node}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={()=>setEditing({id,name:label})}>Переименовать папку</ContextMenuItem>
        <ContextMenuItem onSelect={()=>{
          editLibrary('Удаление папки',l=>({...l,bins:l.bins.filter(b=>b.id!==id)}))
          if(active===id)choose('all')
        }}>Удалить папку, оставить файлы</ContextMenuItem>
      </ContextMenuContent></ContextMenu>
  }
  return <div className="jc-library">
    <div className="jc-library-toolbar">
      <ToolBtn tip="Импорт медиа" cmd="project.import" onClick={async()=>{
        const session=useEditor.getState().sessionId
        const files=await pickAndImport()
        if(bin && session===useEditor.getState().sessionId)putIn(bin.id,files)
      }}><Import/></ToolBtn>
      <ToolBtn tip="Добавить на таймлайн" disabled={!ids.length||ids.some(i=>entries.get(i)?.item.status!=='ready')} onClick={()=>append(ids)}><Plus/></ToolBtn>
      <ToolBtn tip={bin?'Убрать из папки':'Удалить из проекта'} disabled={!ids.length} onClick={()=>remove(ids)}><Trash2/></ToolBtn>
      <label className="jc-library-search"><Search size={13}/><input aria-label="Поиск медиа" placeholder="Поиск медиа" value={query} onChange={ev=>setQuery(ev.target.value)}
        onKeyDown={e=>{ if(e.key==='Escape')setQuery('') }}/>
        {query&&<button aria-label="Очистить поиск" onClick={()=>setQuery('')}><X size={12}/></button>}
      </label>
      <select value={order} aria-label="Сортировка" onChange={e=>setOrder(e.target.value)}>
        <option value="import">По импорту</option><option value="name">По имени</option><option value="duration">По длине</option>
      </select>
      <ToolBtn tip={rows?'Миниатюры':'Список'} onClick={()=>setRows(!rows)}>{rows?<LayoutGrid/>:<List/>}</ToolBtn>
    </div>
    <div className="flex min-h-0 flex-1">
      <div className="jc-library-nav">
        {filters.map(([id,label,Icon])=>folder(id,label,Icon))}
        <div className="jc-bin-title">Папки<ToolBtn tip="Новая папка с выбранными файлами" onClick={()=>setEditing({id:'new',name:''})}><FolderPlus/></ToolBtn></div>
        {editing && <form className="px-1" onSubmit={ev=>{ev.preventDefault();create(editing.id,editing.name)}}>
          <input autoFocus aria-label="Название" className="w-full rounded border border-primary bg-background px-1.5 py-1 text-[11px]" value={editing.name}
            placeholder="Название" onFocus={ev=>ev.target.select()} onKeyDown={ev=>{if(ev.key==='Escape')setEditing(null)}}
            onChange={ev=>setEditing({...editing,name:ev.target.value})} onBlur={()=>setEditing(null)}/>
        </form>}
        {lib.bins.map(b=>folder(b.id,b.name,Folder,true))}
      </div>
      <div className="jc-library-items" data-mode={rows?'rows':'tiles'} data-over={over==='list'||undefined}
        tabIndex={0} role="listbox" aria-label="Медиа проекта" aria-multiselectable
        onKeyDown={ev=>{
          const all=(ev.metaKey||ev.ctrlKey)&&ev.code==='KeyA'
          if(all){ev.preventDefault();setSel(list.map(e=>e.id))}
          if(ev.key==='Escape'){setSel([]);setQuery('')}
          if(ev.key==='Enter'&&ids.length)append(ids)
          if((ev.key==='Delete'||ev.key==='Backspace')&&ids.length){ev.preventDefault();remove(ids)}
        }}
        onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();setOver('list')}}}
        onDragLeave={()=>setOver('')}
        onDrop={async e=>{
          e.preventDefault();setOver('')
          const files=await importDropped([...e.dataTransfer.files])
          if(bin)putIn(bin.id,files)
        }}
        onClick={()=>setSel([])}>
        {list.map((row,index)=>{
          const current=selected.has(row.id)?ids:[row.id]
          return <MediaTile key={row.id} row={row} selected={selected.has(row.id)} current={current}
            remove={()=>remove(current)} inBin={!!bin} rename={()=>setEditing({id:row.id,name:row.name})}
            onSelect={(ev)=>{
              const a=list.findIndex(e=>e.id===anchor.current)
              if(ev.shiftKey && a!==-1) setSel(list.slice(Math.min(a,index),Math.max(a,index)+1).map(e=>e.id))
              else{
                anchor.current=row.id
                if(ev.metaKey||ev.ctrlKey)setSel(selected.has(row.id)?ids.filter(i=>i!==row.id):[...ids,row.id])
                else setSel([row.id])
              }
            }}/>
        })}
        {!list.length && <div className="jc-media-empty">
          {query?<Search size={24}/>:<FolderInput size={30}/>}
          <span>{query?'По запросу ничего не найдено':bin?'Перетащите файлы на название папки':active==='ranges'?'Сохраните диапазон в триммере':active==='favorites'?'Отметьте нужные файлы звёздочкой':'Перетащите файлы из Finder'}</span>
          {query?<button onClick={()=>setQuery('')}>Очистить поиск</button>:active==='all'&&<Button size="xs" variant="secondary" onClick={()=>void pickAndImport()}>Выбрать файлы…</Button>}
        </div>}
      </div>
    </div>
  </div>
}

function MediaTile({row,selected,onSelect,current,remove,inBin,rename}:{
  row:LibraryEntry; selected:boolean; onSelect:(ev:React.MouseEvent)=>void; current:string[]; remove:()=>void; inBin:boolean; rename:()=>void
}){
  const m=row.item
  const bins=useEditor(s=>s.doc.library?.bins??emptyLibrary.bins)
  const star=useEditor(s=>!!s.doc.library?.favorites.includes(row.id))
  const duration=entryDuration(row)
  const open=()=>openInTrimmer(m.id,row.range)
  const fps = useEditor((s) => s.project.fps)
  const thumb = m.thumbs[Math.min(m.thumbs.length - 1, Math.floor(m.thumbs.length / 3))]?.src
  const ready = m.status === 'ready'
  const Icon = m.kind === 'video' ? Film : m.kind === 'audio' ? AudioLines : ImageIcon
  return (
    <ContextMenu>
    <ContextMenuTrigger asChild>
    <div
      data-media-id={row.id} role="option" aria-selected={selected}
      draggable={ready || m.status === "loading"}
      onDragStart={(e) => {
        const payload=current.length>1?JSON.stringify(current):current[0]
        e.dataTransfer.setData(DND.media, payload)
        // запасной канал: WebKit может отбросить нестандартный тип данных
        e.dataTransfer.setData('text/plain', `jc-media:${payload}`)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={(e) => {
        e.stopPropagation()
        e.currentTarget.parentElement?.focus({preventScroll:true})
        onSelect(e)
      }}
      onDoubleClick={() => ready && open()}
      title={`${row.name}\n${m.width ? `${m.width}×${m.height} · ` : ''}${(m.size / 1048576).toFixed(1)} МБ`}
      className={cn(
        'jc-media-tile group',
        selected && 'jc-picked',
      )}
    >
      <div
        className={cn(
          'jc-media-thumbnail',
          m.status === 'offline' && 'offline-hatch',
        )}
      >
        {thumb ? (
          <img src={thumb} alt="" className="absolute inset-0 h-full w-full object-contain" draggable={false} />
        ) : m.kind === 'audio' && m.peaks ? (
          <MiniWave peaks={m.peaks} />
        ) : (
          <Icon className="size-6 text-muted-foreground" />
        )}
        {m.status === 'loading' && <Loader2 className="absolute size-4 animate-spin text-white" />}
        {m.kind === 'video' && m.proxyState && m.proxyState !== 'none' && (
          <span
            title={
              m.proxyState === 'ready'
                ? 'Прокси готов: превью идёт по лёгкой копии, рендер — из оригинала'
                : m.proxyState === 'error'
                  ? 'Прокси не создан'
                  : 'Создаётся прокси для плавного превью'
            }
            className={cn(
              'absolute top-1 left-1 overflow-hidden rounded px-1 text-[9px] font-semibold',
              m.proxyState === 'ready' ? 'bg-emerald-500/80 text-black' : m.proxyState === 'error' ? 'bg-destructive text-white' : 'bg-black/70 text-white',
            )}
          >
            {m.proxyState === 'making' ? `прокси ${Math.round((m.proxyProgress ?? 0) * 100)}%` : m.proxyState === 'queued' ? 'прокси…' : 'прокси'}
            {m.proxyState === 'making' && (
              <span className="absolute bottom-0 left-0 h-px bg-emerald-400" style={{ width: `${(m.proxyProgress ?? 0) * 100}%` }} />
            )}
          </span>
        )}
        {m.status === 'error' && <TriangleAlert className="absolute size-4 text-destructive" />}
        <button className="jc-media-star" aria-label="Избранное" aria-pressed={star} title={star?'Исключить из избранного':'В избранное'} onClick={ev=>{ev.stopPropagation();favorite([row.id],!star)}} onDoubleClick={e=>e.stopPropagation()}>
          <Star size={12} fill={star?'currentColor':'none'}/>
        </button>
        {m.status==='offline' && <span className="absolute left-1 bottom-1 rounded bg-red-950 px-1 text-[10px]">Нет файла</span>}
        {duration > 0 && m.kind!=='image' && Number.isFinite(duration) && (
          <span className="font-tc absolute right-1 bottom-0.5 rounded bg-black/70 px-1 text-[9px] text-white">
            {formatTimecode(duration, fps)}
          </span>
        )}
      </div>
      <div className="jc-media-name">
        <span className="flex items-center gap-1.5">{row.range?<Bookmark size={12}/>:<Icon size={12}/>}<span className="truncate">{row.name}</span></span>
        <small>{row.range?formatTimecode(row.range.in,fps)+' – '+formatTimecode(row.range.out,fps):
          m.kind==='audio'?'Аудио':m.width?m.width+' × '+m.height+(m.hdr?' · HDR':''):m.status==='loading'?'Анализ…':'Нет данных'}{!row.range && m.size>0?' · '+(m.size/1048576).toFixed(1)+' МБ':''}</small>
      </div>
    </div>
    </ContextMenuTrigger>
    <ContextMenuContent className="w-60">
      <ContextMenuItem disabled={!ready} onSelect={() => open()}>
        Открыть в триммере
      </ContextMenuItem>
      <ContextMenuItem disabled={!ready} onSelect={()=>append(current)}>Добавить на таймлайн</ContextMenuItem>
      <ContextMenuItem onSelect={()=>favorite(current,!star)}>{star?'Убрать из избранного':'В избранное'}</ContextMenuItem>
      {row.range && <ContextMenuItem onSelect={rename}>Переименовать фрагмент</ContextMenuItem>}
      {!!bins.length && <ContextMenuSub><ContextMenuSubTrigger>Добавить в папку</ContextMenuSubTrigger>
        <ContextMenuSubContent>{bins.map(b=><ContextMenuItem key={b.id} onSelect={()=>putIn(b.id,current)}>{b.name}</ContextMenuItem>)}</ContextMenuSubContent>
      </ContextMenuSub>}
      {m.kind === 'video' && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem disabled={!ready || !m.path || m.proxyState === 'ready' || m.proxyState === 'making' || m.proxyState === 'queued'} onSelect={() => makeProxy(m.id)}>
            Создать прокси для плавного превью
          </ContextMenuItem>
          <ContextMenuItem disabled={m.proxyState !== 'ready'} onSelect={() => dropProxy(m.id)}>
            Не использовать прокси
          </ContextMenuItem>
        </>
      )}
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" onSelect={remove}>
        {inBin?'Убрать из папки':'Удалить из проекта'}
      </ContextMenuItem>
    </ContextMenuContent>
    </ContextMenu>
  )
}

const MiniWave = memo(function MiniWave({ peaks }: { peaks: Float32Array }) {
  const n = 48
  const step = Math.max(1, Math.floor(peaks.length / n))
  const bars = Array.from({ length: n }, (_, i) => {
    let m = 0
    for (let j = i * step; j < Math.min(peaks.length, (i + 1) * step); j++) m = Math.max(m, peaks[j])
    return m
  })
  return (
    <div className="flex h-3/4 w-full items-center gap-px px-2">
      {bars.map((v, i) => (
        <div key={i} className="flex-1 rounded-sm bg-emerald-400/80" style={{ height: `${Math.max(4, v * 100)}%` }} />
      ))}
    </div>
  )
})
