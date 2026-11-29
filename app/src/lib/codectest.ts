// Сравнение кодеров (JC_CODECTEST=/папка): скорость, битрейт и PSNR на одном сложном ролике 1080p —
// H.264 High через WebCodecs и jurasCodec (нативный HEVC) в режимах постоянного качества и среднего битрейта.
import { ALL_FORMATS, BlobSource, BufferTarget, CanvasSource, Input, Mp4OutputFormat, Output , VideoSampleSink } from 'mediabunny'

const W = 1920, H = 1080, N = 120, FPS = 30

// детерминированный сложный кадр: градиент + движущийся текст + мелкая текстура + шум
function draw(g: CanvasRenderingContext2D, i: number) {
  const grd = g.createLinearGradient(0, 0, W, H)
  grd.addColorStop(0, `hsl(${(i * 3) % 360},60%,40%)`)
  grd.addColorStop(1, `hsl(${(i * 3 + 140) % 360},60%,30%)`)
  g.fillStyle = grd
  g.fillRect(0, 0, W, H)
  let seed = 1234 + i * 7
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  for (let k = 0; k < 400; k++) {
    g.fillStyle = `rgba(255,255,255,${rnd() * 0.25})`
    g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 30, 2 + rnd() * 30)
  }
  g.fillStyle = '#fff'
  g.font = 'bold 120px sans-serif'
  g.fillText(`Кадр ${i} — JurasCodec`, 100 + i * 6, 560)
  for (let y = 800; y < 1000; y += 4) for (let x = 0; x < W; x += 4) if (((x + y + i * 4) >> 2) % 2) { g.fillStyle = '#000'; g.fillRect(x, y, 2, 2) }
}

async function encode(cfg: Record<string, unknown>, pipelined: boolean, cutKeyframes = false) {
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d', { willReadFrequently: false })!
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() })
  if (cfg.__drawOnly) { const t0 = performance.now(); for (let i = 0; i < N; i++) draw(g, i); return { blob: new Blob([new Uint8Array(1)]), ms: performance.now() - t0 } }
  const src = new CanvasSource(c, { keyFrameInterval: 2, latencyMode: 'quality', ...cfg } as never)
  out.addVideoTrack(src, { frameRate: FPS })
  await out.start()
  const t0 = performance.now()
  const pending: Promise<void>[] = []
  for (let i = 0; i < N; i++) {
    draw(g, i)
    const p = src.add(i / FPS, 1 / FPS, cutKeyframes && i % 40 === 0 ? { keyFrame: true } : undefined)
    if (pipelined) { pending.push(p); if (pending.length > 4) await pending.shift() } else await p
  }
  await Promise.all(pending)
  await out.finalize()
  const ms = performance.now() - t0
  return { blob: new Blob([(out.target as BufferTarget).buffer!], { type: 'video/mp4' }), ms }
}

async function psnr(blob: Blob) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS })
  const track = await input.getPrimaryVideoTrack()
  const sink = new VideoSampleSink(track!)
  const ref = document.createElement('canvas'); ref.width = W; ref.height = H
  const rg = ref.getContext('2d', { willReadFrequently: true })!
  const dec = document.createElement('canvas'); dec.width = W; dec.height = H
  const dg = dec.getContext('2d', { willReadFrequently: true })!
  const vals: number[] = []
  for (const i of [15, 60, 105]) {
    const s = await sink.getSample(i / FPS + 0.001)
    if (!s) continue
    s.draw(dg, 0, 0, W, H); s.close()
    draw(rg, i)
    const a = rg.getImageData(0, 0, W, H).data, b = dg.getImageData(0, 0, W, H).data
    let se = 0
    for (let k = 0; k < a.length; k += 4) for (let ch = 0; ch < 3; ch++) { const d = a[k + ch] - b[k + ch]; se += d * d }
    const mse = se / ((a.length / 4) * 3)
    vals.push(10 * Math.log10((255 * 255) / mse))
  }
  return +(vals.reduce((x, y) => x + y, 0) / vals.length).toFixed(2)
}

async function encodeNative(dir: string, quality: number, maxBitrate: number, rateMode = 'quality', bitrate = 8e6) {
  const { invoke, convertFileSrc } = await import('@tauri-apps/api/core')
  const out = `${dir}/jc-${quality}-${rateMode}-${bitrate}.mp4`
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d', { willReadFrequently: true })!
  const t0 = performance.now()
  const mode = await invoke<string>('jc_enc_start', { args: { out, width: W, height: H, fps_num: FPS, fps_den: 1, codec: 'hevc', rate_mode: rateMode, quality, bitrate, max_bitrate: maxBitrate, channels: 0, audio_rate: 48000 } })
  const queue: Promise<unknown>[] = []
  for (let i = 0; i < N; i++) {
    draw(g, i)
    const rgba = new Uint8Array(g.getImageData(0, 0, W, H).data.buffer)
    queue.push(invoke('jc_enc_write', rgba, { headers: { 'x-type': '1', 'x-flags': i % 40 === 0 ? '1' : '0', 'x-index': String(i), 'x-seq': String(i) } }))
    while (queue.length >= 3) await queue.shift()
  }
  await Promise.all(queue)
  await invoke('jc_enc_finish')
  const ms = performance.now() - t0
  const blob = await (await fetch(convertFileSrc(out))).blob()
  return { blob, ms, mode }
}

export async function runCodecTest(dir: string) {
  const res: Record<string, unknown> = {}
  const cases: [string, Record<string, unknown>, boolean, boolean?][] = [
    ['webkit-avc-high-12', { codec: 'avc', bitrate: 12e6, fullCodecString: 'avc1.640028', hardwareAcceleration: 'prefer-hardware' }, true],
  ]
  for (const [name, br, cap] of [['abr-10.7', 10.7e6, 16e6], ['abr-8', 8e6, 12e6], ['abr-16', 16e6, 24e6]] as const) {
    try {
      const { blob, ms, mode } = await encodeNative(dir, 0, cap, 'abr', br)
      res['jurascodec-' + name] = { mode, fps: +((N / ms) * 1000).toFixed(1), mbps: +((blob.size * 8) / (N / FPS) / 1e6).toFixed(2), psnr: await psnr(blob) }
    } catch (e) {
      res['jurascodec-' + name] = 'ошибка: ' + String(e)
    }
  }
  for (const q of [0.85]) {
    try {
      const { blob, ms, mode } = await encodeNative(dir, q, 60e6)
      res['jurascodec-q' + q] = { mode, fps: +((N / ms) * 1000).toFixed(1), mbps: +((blob.size * 8) / (N / FPS) / 1e6).toFixed(2), psnr: await psnr(blob) }
    } catch (e) {
      res['jurascodec-q' + q] = 'ошибка: ' + String(e)
    }
  }
  for (const [name, cfg, pipe, cut] of cases) {
    try {
      const { blob, ms } = await encode(cfg, pipe, cut)
      res[name] = { fps: +((N / ms) * 1000).toFixed(1), mbps: +((blob.size * 8) / (N / FPS) / 1e6).toFixed(2), psnr: blob.size > 10 ? await psnr(blob) : 0 }
    } catch (e) {
      res[name] = `ошибка: ${String(e)}`
    }
  }
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('save_file', new TextEncoder().encode(JSON.stringify(res, null, 2)), { headers: { 'x-path': encodeURIComponent(`${dir}/codectest.json`) } })
}
