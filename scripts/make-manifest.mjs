// Создаёт releases/latest.json — манифест для автообновления Tauri.
// Аргументы: версия, примечания. Базовый адрес — UPDATE_BASE_URL (по умолчанию локальный сервер).
import fs from 'node:fs'
const [version, notes = `JurasCodec ${version}`] = process.argv.slice(2)
const base = (process.env.UPDATE_BASE_URL || 'https://github.com/jurasCode/jurascodec/releases/download').replace(/\/$/, '')
const file = `JurasCodec_${version}_aarch64.app.tar.gz`
const dir = `releases/v${version}`
const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'darwin-aarch64': {
      signature: fs.readFileSync(`${dir}/${file}.sig`, 'utf8').trim(),
      url: `${base}/v${version}/${file}`,
    },
  },
}
fs.writeFileSync(`${dir}/latest.json`, JSON.stringify(manifest, null, 2) + '\n')
fs.copyFileSync(`${dir}/latest.json`, 'releases/latest.json')
console.log(`манифест: releases/latest.json → ${manifest.platforms['darwin-aarch64'].url}`)
