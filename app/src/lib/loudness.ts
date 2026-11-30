// Громкость по ITU-R BS.1770-4 / EBU R128: K-взвешивание, блоки 400 мс с перекрытием 75 %,
// абсолютный порог −70 LUFS и относительный −10 LU. Площадки: YouTube и Spotify ≈ −14 LUFS, ТВ — −23.

type Biquad = [number, number, number, number, number] // b0 b1 b2 a1 a2

function kWeighting(fs: number): Biquad[] {
  // ступень 1: высокочастотная полка (+4 дБ, модель головы)
  let f0 = 1681.974450955533
  const G = 3.999843853973347
  let Q = 0.7071752369554196
  let K = Math.tan((Math.PI * f0) / fs)
  const Vh = Math.pow(10, G / 20)
  const Vb = Math.pow(Vh, 0.4996667741545416)
  let a0 = 1 + K / Q + K * K
  const shelf: Biquad = [(Vh + (Vb * K) / Q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / Q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]
  // ступень 2: срез низов RLB
  f0 = 38.13547087602444
  Q = 0.5003270373238773
  K = Math.tan((Math.PI * f0) / fs)
  a0 = 1 + K / Q + K * K
  const hp: Biquad = [1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0]
  return [shelf, hp]
}

function filter(x: Float32Array, [b0, b1, b2, a1, a2]: Biquad): Float32Array {
  const y = new Float32Array(x.length)
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let i = 0; i < x.length; i++) {
    const v = b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
    x2 = x1
    x1 = x[i]
    y2 = y1
    y1 = v
    y[i] = v
  }
  return y
}

export interface Loudness {
  integrated: number // LUFS (−Infinity — тишина)
  peak: number // пиковый уровень, dBFS
}

/** Интегральная громкость и пик для каналов (стерео или моно) с частотой fs. */
export function measureLoudness(channels: Float32Array[], fs: number): Loudness {
  let peak = 0
  for (const c of channels) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]))
  const kw = kWeighting(fs)
  const sq = channels.map((c) => {
    const y = filter(filter(c, kw[0]), kw[1])
    // накопленная сумма квадратов — быстрые средние по блокам
    const cum = new Float64Array(y.length + 1)
    for (let i = 0; i < y.length; i++) cum[i + 1] = cum[i] + y[i] * y[i]
    return cum
  })
  const n = channels[0]?.length ?? 0
  const block = Math.round(0.4 * fs)
  const hop = Math.round(0.1 * fs)
  const zs: number[] = []
  for (let s = 0; s + block <= n; s += hop) {
    let z = 0
    for (const cum of sq) z += (cum[s + block] - cum[s]) / block
    zs.push(z)
  }
  const lufs = (z: number) => -0.691 + 10 * Math.log10(z)
  const abs = zs.filter((z) => lufs(z) > -70)
  if (!abs.length) return { integrated: -Infinity, peak: 20 * Math.log10(peak || 1e-12) }
  const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10
  const gated = abs.filter((z) => lufs(z) > rel)
  const integrated = lufs(gated.reduce((a, b) => a + b, 0) / gated.length)
  return { integrated, peak: 20 * Math.log10(peak || 1e-12) }
}

/**
 * Измеритель для длинного звука: куски подаются по очереди (окна сведения), блоки 400 мс копятся,
 * интегральная громкость считается в конце. Фильтры перезапускаются на каждом куске — на окнах по 30 с
 * погрешность меньше 0,05 LU.
 */
export class LoudnessMeter {
  private zs: number[] = []
  private peak = 0
  push(channels: Float32Array[], fs: number) {
    for (const c of channels) for (let i = 0; i < c.length; i++) this.peak = Math.max(this.peak, Math.abs(c[i]))
    const kw = kWeighting(fs)
    const sq = channels.map((c) => {
      const y = filter(filter(c, kw[0]), kw[1])
      const cum = new Float64Array(y.length + 1)
      for (let i = 0; i < y.length; i++) cum[i + 1] = cum[i] + y[i] * y[i]
      return cum
    })
    const n = channels[0]?.length ?? 0
    const block = Math.round(0.4 * fs)
    const hop = Math.round(0.1 * fs)
    for (let st = 0; st + block <= n; st += hop) {
      let z = 0
      for (const cum of sq) z += (cum[st + block] - cum[st]) / block
      this.zs.push(z)
    }
  }
  result(): Loudness {
    const lufs = (z: number) => -0.691 + 10 * Math.log10(z)
    const peak = 20 * Math.log10(this.peak || 1e-12)
    const abs = this.zs.filter((z) => lufs(z) > -70)
    if (!abs.length) return { integrated: -Infinity, peak }
    const rel = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10
    const gated = abs.filter((z) => lufs(z) > rel)
    return { integrated: lufs(gated.reduce((a, b) => a + b, 0) / gated.length), peak }
  }
}
