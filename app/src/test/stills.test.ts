import { describe,it,expect,vi,beforeEach } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { thumbnailKey } from '@/engine/thumbnails'
import { stillName } from '@/lib/freeze'
import { writeBlob } from '@/lib/saveFile'
import { newProject,useEditor } from '@/store/editor'
import { fadePath, effectiveFades } from '@/lib/fades'
import { makeEvent } from '@/store/editor'
import { changeControl } from '@/lib/eventControls'

vi.mock('@tauri-apps/api/core',()=>({invoke:vi.fn(),convertFileSrc:(s:string)=>s}))
const io=vi.mocked(invoke)

describe('Снимки и миниатюры',()=>{
  beforeEach(()=>{newProject();io.mockReset().mockResolvedValue(undefined)})
  it('подмена исходника по прежнему пути исключает старые детальные миниатюры',()=>{
    const media={id:'a',url:'asset:///a',thumbs:[{t:0,src:'photo'}]}
    expect(thumbnailKey(media)).toBe(thumbnailKey({...media}))
    expect(thumbnailKey(media)).not.toBe(thumbnailKey({...media,thumbs:[...media.thumbs]}))
  })
  it('у стоп-кадра уникальное имя в пределах выбранной папки',()=>{
    const a=stillName('../..\\сцена:2/сюжет\n',228)
    expect(a).not.toMatch(/[\\/:]|\n|^\./)
    expect(a).toContain('кадр 228')
    expect(a).toMatch(/\.png$/)
    expect(new TextEncoder().encode(stillName('🎥'.repeat(260),700)).length).toBeLessThan(255)
    expect(a).not.toBe(stillName('../..\\сцена:2/сюжет\n',228))
  })
  it('файл PNG публикуется только после записи и не затирает существующий стоп-кадр',async()=>{
    await writeBlob('/tmp/1.png',new Blob(['abc']),true)
    const calls=io.mock.calls
    expect(calls.map(c=>c[0])).toEqual(['save_file','commit_render_file'])
    const temp=(calls[1][1] as {temp:string}).temp
    expect(temp).toMatch(/^\/tmp\/\.jc-render-.+\.png$/)
    expect(calls[1][1]).toEqual({path:'/tmp/1.png',temp,exclusive:true})
    expect(calls[0][2]).toMatchObject({headers:{'x-path':encodeURIComponent(temp)}})
  })
  it('отказывает при совпадении с проектом и убирает временный файл при отказе диска',async()=>{
    useEditor.setState({projectPath:'/tmp/Монтаж.jcp'})
    await expect(writeBlob('/tmp/монтаж.JCP',new Blob(['a']))).rejects.toThrow('используется')
    expect(io).not.toHaveBeenCalled()
    io.mockRejectedValueOnce(new Error('диск'))
    await expect(writeBlob('/tmp/монтаж.png',new Blob(['file']))).rejects.toThrow('диск')
    expect(io.mock.calls.map(c=>c[0])).toEqual(['save_file','remove_render_file'])
  })
})

describe('Меню фейда',()=>{
  it('рисует тот же закон звукового фейда и обратное направление',()=>{
    expect(fadePath('linear',true,false,1,16,12)).toContain('9.00,3.93')
    expect(fadePath('linear',false,false,1,16,12)).toContain('9.00,6.00')
    expect(fadePath('linear',false,true,1,16,12)).toMatch(/^M1\.00,1\.00 .*L17\.00,11\.00$/)
  })
  it('различает выключение и возврат автоматического перекрытия',()=>{
    const left=makeEvent({kind:'video',trackId:'v',start:0,length:5})
    const right={...left,id:'right',start:4,fadeOut:0.2}
    const off=changeControl(right,'fade-in',0)
    expect(effectiveFades(off,[left,off]).fadeIn).toBe(0)
    const reset=changeControl(off,'fade-in',0,true)
    expect(effectiveFades(reset,[left,reset])).toMatchObject({fadeIn:1,fadeOut:.2})
  })
})
