// Шумоподавление JurasCodec: спектральное вычитание с оценкой шума по минимумам (как у монтажных программ).
// STFT 1024 отсчёта, шаг 256, окно Ханна; шум по каждой частоте — медленно растущий минимум сглаженной мощности.
// Задержка — 1024 отсчёта (при сведении в файл компенсируется программой).
const N = 1024
const HOP = 256

function fft(re, im, inv) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t
      t = im[i]; im[i] = im[j]; im[j] = t
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inv ? 2 : -2) * Math.PI) / len
    const wr = Math.cos(ang), wi = Math.sin(ang)
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2
        const xr = re[b] * cr - im[b] * ci
        const xi = re[b] * ci + im[b] * cr
        re[b] = re[a] - xr; im[b] = im[a] - xi
        re[a] += xr; im[a] += xi
        const t = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = t
      }
    }
  }
}

class Channel {
  constructor() {
    this.inBuf = new Float32Array(N)
    this.outBuf = new Float32Array(N + HOP)
    this.fill = 0
    this.pos = 0 // сколько новых отсчётов накоплено до следующего кадра
    this.ready = new Float32Array(0)
    this.readyPos = 0
    this.power = new Float32Array(N / 2 + 1)
    this.noise = new Float32Array(N / 2 + 1).fill(1e9)
    // минимум за скользящее окно: U подокон по V кадров (≈1 с), шум — наименьший из минимумов подокон
    this.subMin = Array.from({ length: U }, () => new Float32Array(N / 2 + 1).fill(1e9))
    this.curMin = new Float32Array(N / 2 + 1).fill(1e9)
    this.sub = 0
    this.gain = new Float32Array(N / 2 + 1).fill(1)
    this.frames = 0
    this.queue = [] // готовые к выдаче отсчёты
  }
}

const win = new Float32Array(N)
for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)
// Ханн на анализе и синтезе с перекрытием 75 %: сумма квадратов окна = 1,5
const NORM = 1 / 1.5
const BIAS = 2.2
const U = 8
const V = 24

class Denoise extends AudioWorkletProcessor {
  constructor(opts) {
    super()
    const p = (opts && opts.processorOptions) || {}
    this.floor = Math.pow(10, -(p.reduction ?? 18) / 20) // глубина подавления
    this.over = 0.6 + (p.sensitivity ?? 0.5) * 1.2 // насколько уверенно считать звук шумом
    this.ch = []
    this.re = new Float32Array(N)
    this.im = new Float32Array(N)
    this.hist = [] // входной хвост на канал
  }

  frame(c, frameIn) {
    const re = this.re, im = this.im
    for (let i = 0; i < N; i++) { re[i] = frameIn[i] * win[i]; im[i] = 0 }
    fft(re, im, false)
    c.frames++
    for (let k = 0; k <= N / 2; k++) {
      const pw = re[k] * re[k] + im[k] * im[k]
      c.power[k] = c.frames === 1 ? pw : 0.85 * c.power[k] + 0.15 * pw
      // оценка шума: минимум сглаженной мощности за последнюю ~секунду (речь в паузах между словами не мешает)
      if (c.power[k] < c.curMin[k]) c.curMin[k] = c.power[k]
      let m = c.curMin[k]
      for (let u = 0; u < U; u++) if (c.subMin[u][k] < m) m = c.subMin[u][k]
      c.noise[k] = m
      // минимум сглаженной мощности ниже среднего уровня шума — поправка BIAS (минимальная статистика)
      const g = Math.max(this.floor, 1 - (this.over * BIAS * c.noise[k]) / (c.power[k] + 1e-12))
      // сглаживание усиления во времени — меньше «булькающих» артефактов
      c.gain[k] = g > c.gain[k] ? 0.6 * g + 0.4 * c.gain[k] : 0.35 * g + 0.65 * c.gain[k]
      const gk = c.frames < 6 ? 1 : c.gain[k]
      re[k] *= gk; im[k] *= gk
      if (k > 0 && k < N / 2) { re[N - k] = re[k]; im[N - k] = -im[k] }
    }
    // смена подокна минимума
    if (c.frames % V === 0) {
      c.subMin[c.sub].set(c.curMin)
      c.sub = (c.sub + 1) % U
      c.curMin.fill(1e9)
    }
    fft(re, im, true)
    const out = new Float32Array(N)
    for (let i = 0; i < N; i++) out[i] = (re[i] / N) * win[i] * NORM
    return out
  }

  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0]
    for (let ci = 0; ci < output.length; ci++) {
      if (!this.ch[ci]) {
        this.ch[ci] = new Channel()
        // ring — кольцевой входной буфер N, acc — накопитель перекрытия, fifo — готовые отсчёты
        this.hist[ci] = { ring: new Float32Array(N), w: 0, n: 0, acc: new Float32Array(N), fifo: new Float32Array(N * 2), fr: 0, fw: 0, frame: new Float32Array(N) }
      }
      const c = this.ch[ci]
      const h = this.hist[ci]
      const src = input[ci] || input[0]
      const dst = output[ci]
      for (let i = 0; i < dst.length; i++) {
        h.ring[h.w] = src ? src[i] : 0
        h.w = (h.w + 1) % N
        h.n++
        if (h.n % HOP === 0) {
          // кадр — последние N отсчётов по порядку
          for (let k = 0; k < N; k++) h.frame[k] = h.ring[(h.w + k) % N]
          const f = this.frame(c, h.frame)
          for (let k = 0; k < N; k++) h.acc[k] += f[k]
          for (let k = 0; k < HOP; k++) {
            h.fifo[h.fw] = h.acc[k]
            h.fw = (h.fw + 1) % h.fifo.length
          }
          h.acc.copyWithin(0, HOP)
          h.acc.fill(0, N - HOP)
        }
        if (h.fr !== h.fw) {
          dst[i] = h.fifo[h.fr]
          h.fr = (h.fr + 1) % h.fifo.length
        } else dst[i] = 0
      }
    }
    return true
  }
}

registerProcessor('jc-denoise', Denoise)
