// Локальный сервер обновлений для тестов: отдаёт папку releases/ на http://localhost:8787
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
const root = path.resolve('releases')
const port = Number(process.env.PORT || 8787)
http
  .createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname))
    if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
      res.writeHead(404).end('not found')
      return
    }
    const type = p.endsWith('.json') ? 'application/json' : 'application/octet-stream'
    res.writeHead(200, { 'content-type': type, 'content-length': fs.statSync(p).size, 'cache-control': 'no-store' })
    fs.createReadStream(p).pipe(res)
    console.log(new Date().toISOString(), req.method, req.url)
  })
  .listen(port, '127.0.0.1', () => console.log(`сервер обновлений: http://localhost:${port}/latest.json`))
