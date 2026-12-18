// Аудиоэффекты дорожек на узлах Web Audio: одинаково звучат в превью (AudioContext)
// и в рендере (OfflineAudioContext). Цепочка: вход → эффекты по порядку → выход.

import type { AudioFx, AudioFxType } from '@/store/types'

export interface AfxParam {
  k: string
  label: string
  min: number
  max: number
  step: number
  def: number
  unit?: string
}

export const AFX_LIST: { type: AudioFxType; label: string; hint: string }[] = [
  { type: 'eq', label: 'Эквалайзер', hint: 'Три полосы: низы, середина, верха' },
  { type: 'highpass', label: 'Срез низов', hint: 'Убирает гул, ветер, стук по микрофону' },
  { type: 'denoise', label: 'Шумоподавление', hint: 'Убирает постоянный шум (гул, кондиционер, улица) прямо под голосом' },
  { type: 'gate', label: 'Шумовой гейт', hint: 'Глушит фоновый шум в паузах речи' },
  { type: 'comp', label: 'Компрессор', hint: 'Выравнивает громкость голоса' },
  { type: 'limiter', label: 'Лимитер', hint: 'Не даёт звуку перегружаться' },
  { type: 'reverb', label: 'Реверберация', hint: 'Эффект помещения' },
  { type: 'delay', label: 'Эхо', hint: 'Задержка с повторами' },
]

export const AFX_PARAMS: Record<AudioFxType, AfxParam[]> = {
  eq: [
    { k: 'low', label: 'Низы (120 Гц)', min: -15, max: 15, step: 0.5, def: 0, unit: 'дБ' },
    { k: 'mid', label: 'Середина', min: -15, max: 15, step: 0.5, def: 0, unit: 'дБ' },
    { k: 'midFreq', label: 'Частота середины', min: 200, max: 6000, step: 10, def: 1000, unit: 'Гц' },
    { k: 'high', label: 'Верха (8 кГц)', min: -15, max: 15, step: 0.5, def: 0, unit: 'дБ' },
  ],
  highpass: [{ k: 'freq', label: 'Частота среза', min: 20, max: 400, step: 1, def: 80, unit: 'Гц' }],
  denoise: [
    { k: 'reduction', label: 'Подавление', min: 6, max: 30, step: 1, def: 18, unit: 'дБ' },
    { k: 'sensitivity', label: 'Чувствительность', min: 0, max: 1, step: 0.01, def: 0.5 },
  ],
  gate: [
    { k: 'threshold', label: 'Порог', min: -80, max: -10, step: 1, def: -50, unit: 'дБ' },
    { k: 'range', label: 'Подавление', min: 0, max: 60, step: 1, def: 30, unit: 'дБ' },
  ],
  comp: [
    { k: 'threshold', label: 'Порог', min: -60, max: 0, step: 0.5, def: -20, unit: 'дБ' },
    { k: 'ratio', label: 'Степень', min: 1, max: 20, step: 0.1, def: 4, unit: ':1' },
    { k: 'attack', label: 'Атака', min: 0.001, max: 0.2, step: 0.001, def: 0.01, unit: 'с' },
    { k: 'release', label: 'Восстановление', min: 0.02, max: 1, step: 0.01, def: 0.2, unit: 'с' },
    { k: 'makeup', label: 'Усиление', min: 0, max: 24, step: 0.5, def: 6, unit: 'дБ' },
  ],
  limiter: [
    { k: 'ceiling', label: 'Потолок', min: -12, max: 0, step: 0.1, def: -1, unit: 'дБ' },
    { k: 'gain', label: 'Усиление на входе', min: 0, max: 18, step: 0.5, def: 0, unit: 'дБ' },
  ],
  reverb: [
    { k: 'size', label: 'Размер помещения', min: 0.2, max: 6, step: 0.1, def: 1.8, unit: 'с' },
    { k: 'mix', label: 'Доля эффекта', min: 0, max: 1, step: 0.01, def: 0.25 },
  ],
  delay: [
    { k: 'time', label: 'Задержка', min: 0.02, max: 1.5, step: 0.01, def: 0.3, unit: 'с' },
    { k: 'feedback', label: 'Повторы', min: 0, max: 0.9, step: 0.01, def: 0.35 },
    { k: 'mix', label: 'Доля эффекта', min: 0, max: 1, step: 0.01, def: 0.3 },
  ],
}

export const afxLabel = (t: AudioFxType) => AFX_LIST.find((f) => f.type === t)?.label ?? t
export const afxParam = (f: AudioFx, k: string) => f.params[k] ?? AFX_PARAMS[f.type].find((p) => p.k === k)?.def ?? 0
export const defaultParams = (t: AudioFxType) => Object.fromEntries(AFX_PARAMS[t].map((p) => [p.k, p.def]))

const db = (v: number) => Math.pow(10, v / 20)

/** Импульсная характеристика помещения: шум с экспоненциальным затуханием (детерминированный). */
function impulse(ctx: BaseAudioContext, seconds: number) {
  const n = Math.max(1, Math.floor(ctx.sampleRate * seconds))
  const buf = ctx.createBuffer(2, n, ctx.sampleRate)
  let seed = 12345
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c)
    for (let i = 0; i < n; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      d[i] = ((seed / 0x7fffffff) * 2 - 1) * Math.pow(1 - i / n, 3)
    }
  }
  return buf
}

/** Гейт: огибающая сигнала управляет усилением (WaveShaper по уровню, сглаженный). */
function gate(ctx: BaseAudioContext, input: AudioNode, output: AudioNode, f: AudioFx) {
  const thr = db(afxParam(f, 'threshold'))
  const floor = db(-afxParam(f, 'range'))
  // детектор: |x| → сглаживание → кривая «ниже порога — floor, выше — 1» → управляет усилением
  const vca = ctx.createGain()
  vca.gain.value = 0
  const rect = ctx.createWaveShaper()
  const N = 1024
  const abs = new Float32Array(N)
  for (let i = 0; i < N; i++) abs[i] = Math.abs((i / (N - 1)) * 2 - 1)
  rect.curve = abs
  const smooth = ctx.createBiquadFilter()
  smooth.type = 'lowpass'
  smooth.frequency.value = 12
  const shape = ctx.createWaveShaper()
  const curve = new Float32Array(N)
  for (let i = 0; i < N; i++) {
    const lvl = Math.abs((i / (N - 1)) * 2 - 1) * 1.6 // среднее |x| синуса ≈ 0,64 от пика
    const k = Math.min(1, Math.max(0, (lvl - thr * 0.5) / (thr * 0.5 + 1e-9)))
    curve[i] = floor + (1 - floor) * k
  }
  shape.curve = curve
  input.connect(rect).connect(smooth).connect(shape).connect(vca.gain)
  input.connect(vca).connect(output)
}

/** Построить цепочку эффектов. Возвращает вход, выход и функцию освобождения (останавливает AudioWorklet). */
export function buildChain(ctx: BaseAudioContext, fx: AudioFx[] | undefined): { input: GainNode; output: AudioNode; dispose: () => void } {
  const input = ctx.createGain()
  const worklets: AudioWorkletNode[] = []
  let last: AudioNode = input
  for (const f of fx ?? []) {
    if (f.bypass) continue
    const p = (k: string) => afxParam(f, k)
    switch (f.type) {
      case 'eq': {
        const lo = ctx.createBiquadFilter()
        lo.type = 'lowshelf'
        lo.frequency.value = 120
        lo.gain.value = p('low')
        const mid = ctx.createBiquadFilter()
        mid.type = 'peaking'
        mid.frequency.value = p('midFreq')
        mid.Q.value = 0.9
        mid.gain.value = p('mid')
        const hi = ctx.createBiquadFilter()
        hi.type = 'highshelf'
        hi.frequency.value = 8000
        hi.gain.value = p('high')
        last.connect(lo).connect(mid).connect(hi)
        last = hi
        break
      }
      case 'highpass': {
        const h = ctx.createBiquadFilter()
        h.type = 'highpass'
        h.frequency.value = p('freq')
        h.Q.value = 0.707
        last.connect(h)
        last = h
        break
      }
      case 'denoise': {
        // спектральное шумоподавление (public/nr-worklet.js); пока модуль не загружен — звук проходит как есть
        if (!workletReady.has(ctx)) break
        const node = new AudioWorkletNode(ctx, 'jc-denoise', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [2],
          channelCount: 2,
          channelCountMode: 'explicit',
          processorOptions: { reduction: p('reduction'), sensitivity: p('sensitivity') },
        })
        worklets.push(node)
        last.connect(node)
        last = node
        break
      }
      case 'gate': {
        const out = ctx.createGain()
        gate(ctx, last, out, f)
        last = out
        break
      }
      case 'comp':
      case 'limiter': {
        const pre = ctx.createGain()
        const c = ctx.createDynamicsCompressor()
        const post = ctx.createGain()
        if (f.type === 'comp') {
          c.threshold.value = p('threshold')
          c.ratio.value = p('ratio')
          c.attack.value = p('attack')
          c.release.value = p('release')
          c.knee.value = 6
          post.gain.value = db(p('makeup'))
        } else {
          pre.gain.value = db(p('gain'))
          c.threshold.value = p('ceiling') - 1
          c.ratio.value = 20
          c.attack.value = 0.001
          c.release.value = 0.08
          c.knee.value = 0
        }
        // компрессор Web Audio сам добавляет «автоусиление» (1/полный_диапазон)^0,6 — убираем его,
        // иначе лимитер поднимает громкость вместо ограничения
        const T = c.threshold.value
        const R = c.ratio.value
        post.gain.value *= Math.pow(10, (0.6 * T * (1 - 1 / R)) / 20)
        last.connect(pre).connect(c).connect(post)
        last = post
        break
      }
      case 'reverb':
      case 'delay': {
        const out = ctx.createGain()
        const dry = ctx.createGain()
        const wet = ctx.createGain()
        const mix = p('mix')
        dry.gain.value = 1 - mix * 0.5
        wet.gain.value = mix
        last.connect(dry).connect(out)
        if (f.type === 'reverb') {
          const conv = ctx.createConvolver()
          conv.buffer = impulse(ctx, p('size'))
          last.connect(conv).connect(wet).connect(out)
        } else {
          const d = ctx.createDelay(2)
          d.delayTime.value = p('time')
          const fb = ctx.createGain()
          fb.gain.value = p('feedback')
          last.connect(d)
          d.connect(fb).connect(d)
          d.connect(wet).connect(out)
        }
        last = out
        break
      }
    }
  }
  return {
    input,
    output: last,
    dispose: () => {
      for (const w of worklets) {
        w.port.postMessage('stop')
        w.disconnect()
      }
      input.disconnect()
      last.disconnect()
    },
  }
}

/** Ключ цепочки: перестраивать узлы только при изменении эффектов. */
export const chainKey = (fx: AudioFx[] | undefined) => JSON.stringify(fx ?? [])

/** Длина «хвоста» цепочки, с: сколько звучит эффект после конца сигнала (реверберация, эхо с повторами). */
export function effectTail(fx: AudioFx[] | undefined): number {
  let tail = 0
  for (const f of fx ?? []) {
    if (f.bypass) continue
    if (f.type === 'reverb') tail = Math.max(tail, afxParam(f, 'size'))
    // шумоподавлению нужно ~1,5 с звука, чтобы оценить шум, — иначе на стыке окон сведения проскочит шум
    if (f.type === 'denoise') tail = Math.max(tail, 1.5)
    if (f.type === 'delay') {
      const fb = Math.max(0.01, afxParam(f, 'feedback'))
      // повторы затухают до −60 дБ
      tail = Math.max(tail, afxParam(f, 'time') * Math.min(40, Math.ceil(Math.log(0.001) / Math.log(fb))))
    }
  }
  return Math.min(10, tail)
}

// ---------------------------------------------------------------- модуль шумоподавления

const workletReady = new WeakSet<BaseAudioContext>()
const workletLoading = new WeakMap<BaseAudioContext, Promise<void>>()

/** Загрузить модуль шумоподавления в аудиоконтекст (один раз на контекст). */
export function ensureWorklet(ctx: BaseAudioContext): Promise<void> {
  if (!ctx.audioWorklet || workletReady.has(ctx)) return Promise.resolve()
  let p = workletLoading.get(ctx)
  if (!p) {
    p = ctx.audioWorklet
      .addModule('/nr-worklet.js')
      .then(() => void workletReady.add(ctx))
      .catch(() => {})
    workletLoading.set(ctx, p)
  }
  return p
}

/** Задержка цепочки, отсчётов: каждое шумоподавление — 1024 (STFT). */
export const NR_LATENCY = 1024
export const chainLatency = (fx: AudioFx[] | undefined) => (fx ?? []).filter((f) => f.type === 'denoise' && !f.bypass).length * NR_LATENCY
