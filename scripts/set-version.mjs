// Устанавливает версию во всех манифестах: package.json, tauri.conf.json, Cargo.toml.
import fs from 'node:fs'
const v = process.argv[2]
if (!/^\d+\.\d+\.\d+$/.test(v ?? '')) {
  console.error('Использование: node scripts/set-version.mjs 0.1.1')
  process.exit(1)
}
for (const f of ['app/package.json', 'app/src-tauri/tauri.conf.json']) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'))
  j.version = v
  fs.writeFileSync(f, JSON.stringify(j, null, 2) + '\n')
}
const cargo = 'app/src-tauri/Cargo.toml'
fs.writeFileSync(cargo, fs.readFileSync(cargo, 'utf8').replace(/^version = ".*"$/m, `version = "${v}"`))
console.log(`версия ${v}`)
