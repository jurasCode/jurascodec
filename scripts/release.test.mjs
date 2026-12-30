// Изолированные проверки подготовки выпуска. Скрипт не собирает приложение и ничего не публикует.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repo=fileURLToPath(new URL('../',import.meta.url))
const json=['app/package.json','app/package-lock.json','app/src-tauri/tauri.conf.json']
const cargo=['app/src-tauri/Cargo.toml','app/src-tauri/Cargo.lock']
const files=[...json,...cargo]
function fixture(t) {
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'jc-release-test-'))
  t.after(()=>fs.rmSync(cwd,{recursive:true,force:true}))
  for(const name of [...files,'scripts/release.sh','scripts/set-version.mjs']){
    fs.mkdirSync(path.dirname(path.join(cwd,name)),{recursive:true})
    fs.copyFileSync(path.join(repo,name),path.join(cwd,name))
  }
  const read=name=>fs.readFileSync(path.join(cwd,name),'utf8')
  const run=(cmd,args,pass=true)=>{
    const env={PATH:process.env.PATH,HOME:cwd,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',
      GIT_TERMINAL_PROMPT:'0',CHECK_ONLY:'1',PUBLISH:'1'}
    const r=spawnSync(cmd,args,{cwd,env,encoding:'utf8',timeout:8000})
    assert.ifError(r.error)
    if(pass)assert.equal(r.status,0,r.stderr)
    else assert.equal(r.status,1,r.stderr)
    return r.stderr+r.stdout
  }
  return {cwd,read,run}
}

test('обновление синхронно меняет версии в пяти файлах и сохраняет зависимости',t=>{
  const {read,run}=fixture(t)
  const before=files.map(read)
  const orig=JSON.parse(before[0]).version
  const next=orig==='1.2.3'?'1.2.4':'1.2.3'
  run(process.execPath,['scripts/set-version.mjs',next])
  for(const name of json)assert.equal(JSON.parse(read(name)).version,next)
  assert.equal(JSON.parse(read(json[1])).packages[''].version,next)
  for(const name of cargo)assert.ok(read(name).includes('name = "jurascodec"\nversion = "'+next+'"'))
  run(process.execPath,['scripts/set-version.mjs',orig])
  assert.deepEqual(files.map(read),before)
})
test('неверная версия и отсутствующий Cargo.lock не изменяют остальные файлы',t=>{
  const {cwd,read,run}=fixture(t)
  const before=files.map(read)
  run(process.execPath,['scripts/set-version.mjs','01.1.1'],false)
  assert.deepEqual(files.map(read),before)
  fs.unlinkSync(path.join(cwd,cargo[1]))
  run(process.execPath,['scripts/set-version.mjs','1.2.3'],false)
  assert.deepEqual(files.slice(0,-1).map(read),before.slice(0,-1))
})
test('предварительная проверка отклоняет занятые теги, невалидную версию и лишние файлы',t=>{
  const {cwd,run}=fixture(t)
  const git=(...args)=>run('git',args)
  const check=(v,ok)=>run('bash',['scripts/release.sh',v],ok)
  git('init','-q')
  git('add','app','scripts')
  git('-c','user.email=test@localhost','-c','user.name=Test','commit','-q','-m','test')
  const remote=path.join(cwd,'.git','test-remote.git')
  git('init','--bare','-q',remote)
  git('remote','add','origin',remote)
  assert.match(check('1.2.3',true),/пройдена/)
  git('tag','v1.2.3')
  assert.match(check('1.2.3',false),/уже существует/)
  assert.match(check('01.2.4',false),/Неверная версия/)
  fs.writeFileSync(path.join(cwd,'outside.txt'),'test')
  assert.match(check('1.2.4',false),/чистоту рабочей копии/)
})
