// Уведомления о сторонних компонентах (THIRD_PARTY_NOTICES): все зависимости программы —
// npm-пакеты интерфейса (только рабочие, без инструментов сборки) и Rust-крейты нативной части —
// с лицензией, адресом проекта и текстом лицензии. Одинаковые тексты печатаются один раз.
// Результат: app/public/licenses.txt (показывается в «О программе → Лицензии»).
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const app = path.join(root, 'app')
const LICENSE_RE = /^(licen[cs]e|copying|notice)(\.|-|$)/i

function licenseTexts(dir) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => LICENSE_RE.test(f))
    .sort()
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim())
}

// ---------------------------------------------------------------- npm
const tree = JSON.parse(execSync('npm ls --omit=dev --all --json', { cwd: app, maxBuffer: 64 << 20 }).toString())
const npm = new Map()
;(function walk(deps) {
  for (const [name, d] of Object.entries(deps ?? {})) {
    if (!d.version || npm.has(`${name}@${d.version}`)) continue
    const dir = path.join(app, 'node_modules', name)
    let pkg = {}
    try {
      pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
    } catch {}
    const repo = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url
    npm.set(`${name}@${d.version}`, { name, version: d.version, license: pkg.license ?? 'см. текст', url: pkg.homepage ?? repo ?? '', texts: licenseTexts(dir) })
    walk(d.dependencies)
  }
})(tree.dependencies)

// ---------------------------------------------------------------- cargo
const meta = JSON.parse(
  execSync('cargo metadata --format-version 1 --filter-platform aarch64-apple-darwin --manifest-path src-tauri/Cargo.toml', { cwd: app, maxBuffer: 256 << 20 }).toString(),
)
const own = new Set(meta.workspace_members)
// только крейты, которые реально попадают в сборку macOS (normal-зависимости, без dev)
const resolve = new Map(meta.resolve.nodes.map((n) => [n.id, n]))
const used = new Set()
;(function visit(id) {
  if (used.has(id)) return
  used.add(id)
  for (const d of resolve.get(id)?.deps ?? []) if (d.dep_kinds.some((k) => k.kind !== 'dev')) visit(d.pkg)
})(meta.resolve.root)
const crates = meta.packages
  .filter((p) => used.has(p.id) && !own.has(p.id))
  .map((p) => ({
    name: p.name,
    version: p.version,
    license: p.license ?? (p.license_file ? 'см. текст' : 'не указана'),
    url: p.repository ?? p.homepage ?? '',
    texts: licenseTexts(path.dirname(p.manifest_path)),
  }))

// ---------------------------------------------------------------- вывод
const items = [...[...npm.values()].map((x) => ({ ...x, kind: 'npm' })), ...crates.map((x) => ({ ...x, kind: 'crate' }))].sort((a, b) =>
  a.name.localeCompare(b.name),
)
const texts = new Map()
for (const it of items)
  for (const t of it.texts) {
    const h = crypto.createHash('sha1').update(t).digest('hex').slice(0, 8)
    if (!texts.has(h)) texts.set(h, { text: t, users: [] })
    texts.get(h).users.push(`${it.name} ${it.version}`)
    ;(it.refs ??= []).push(h)
  }

let out = `JurasCodec — сторонние компоненты\n${'='.repeat(40)}\n\n`
out += `Программа использует компоненты с открытым исходным кодом. Ниже — их список, лицензии и тексты лицензий.\n`
out += `Кодирование H.264/HEVC/AAC выполняется системными средствами macOS (VideoToolbox, AVFoundation).\n`
out += `Создано: ${new Date().toISOString().slice(0, 10)} · компонентов: ${items.length}\n\n`
out += `КОМПОНЕНТЫ\n${'-'.repeat(40)}\n`
for (const it of items) out += `${it.name} ${it.version} — ${it.license}${it.url ? ` — ${it.url.replace(/^git\+/, '')}` : ''}${it.refs ? ` [текст ${it.refs.join(', ')}]` : ''}\n`
out += `\nТЕКСТЫ ЛИЦЕНЗИЙ\n${'-'.repeat(40)}\n`
for (const [h, { text, users }] of texts) out += `\n[текст ${h}] — ${users.length > 6 ? `${users.slice(0, 6).join(', ')} и ещё ${users.length - 6}` : users.join(', ')}\n\n${text}\n`
fs.writeFileSync(path.join(app, 'public', 'licenses.txt'), out)
console.log(`licenses.txt: ${items.length} компонентов (npm ${npm.size}, крейтов ${crates.length}), текстов ${texts.size}, ${(out.length / 1024).toFixed(0)} КБ`)
void os
