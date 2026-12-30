// Обновляем и манифесты, и файлы зависимостей без запуска npm и Cargo.
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'

const version=process.argv[2]
if(!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version??'')){
  console.error('Укажите версию в формате 1.0.2')
  process.exit(1)
}

const changes=[]
function prepare(path,transform){
  const before=fs.readFileSync(path,'utf8')
  const after=transform(before)
  if(before!==after)changes.push({path,after,before,temp:path+'.'+randomUUID()+'.tmp'})
}

for(const path of ['app/package.json','app/package-lock.json','app/src-tauri/tauri.conf.json']){
  prepare(path,before=>{
    const manifest=JSON.parse(before)
    if(typeof manifest.version!=='string')throw new Error('В файле нет версии · '+path)
    manifest.version=version
    if(path.endsWith('package-lock.json')) manifest.packages[''].version=version
    return JSON.stringify(manifest,null,2)+'\n'
  })
}

function updatePackage(text,header){
  const blocks=text.split(/(?=^\[)/m)
  const targets=blocks.filter(block=>block.startsWith(header)&&/^name\s*=\s*"jurascodec"\s*$/m.test(block))
  if(targets.length!==1||!/^version\s*=\s*"[^"]+"/m.test(targets[0]))throw new Error('Не найдена однозначная версия jurascodec · '+header)
  return blocks.map(block=>block===targets[0]?block.replace(/^version\s*=\s*"[^"]+"/m,'version = "'+version+'"'):block).join('')
}
prepare('app/src-tauri/Cargo.toml',text=>updatePackage(text,'[package]'))
prepare('app/src-tauri/Cargo.lock',text=>updatePackage(text,'[[package]]'))

// Проверяем все пять файлов до замены первого. При ошибке публикации возвращаем прежнее содержимое.
const staged=[],published=[]
try{
  for(const file of changes){
    fs.writeFileSync(file.temp,file.after,{flag:'wx'})
    staged.push(file)
  }
  for(const file of staged){
    fs.renameSync(file.temp,file.path)
    published.push(file)
  }
}catch(e){
  for(const file of published.reverse()){
    fs.writeFileSync(file.temp,file.before,{flag:'wx'})
    fs.renameSync(file.temp,file.path)
  }
  throw e
}finally{
  for(const file of staged) if(fs.existsSync(file.temp))fs.unlinkSync(file.temp)
}
console.log('Версия '+version)
