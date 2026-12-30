// Самопроверка рендера внутри настольной версии (WebKit).
// Запуск: окно с адресом …#selftest=/папка/для/отчёта — собирает тестовый проект,
// рендерит его в H.264 и HEVC, переимпортирует результат и пишет selftest.json.

import { canEncodeAudio, canEncodeVideo } from 'mediabunny'
import { exportProject } from '@/engine/export'
import { importPaths } from '@/engine/media'
import { addFx, mediaById, newProject, placeGenerator, placeMedia, projectEnd, useEditor } from '@/store/editor'

function sineWav(seconds: number, freq: number, rate = 48000) {
  const n = Math.round(seconds * rate)
  const buf = new ArrayBuffer(44 + n * 4)
  const v = new DataView(buf)
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true); v.setUint32(24, rate, true)
  v.setUint32(28, rate * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * 4, true)
  for (let i = 0; i < n; i++) {
    const s = Math.round(Math.sin((2 * Math.PI * freq * i) / rate) * 8000)
    v.setInt16(44 + i * 4, s, true)
    v.setInt16(46 + i * 4, s, true)
  }
  return new File([buf], 'tone.wav', { type: 'audio/wav' })
}

async function write(path: string, data: Uint8Array) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('save_file', data, { headers: { 'x-path': encodeURIComponent(path) } })
}

export async function runSelfTest(dir: string) {
  const report: Record<string, unknown> = { ua: navigator.userAgent, steps: [] as string[] }
  const step = (s: string) => (report.steps as string[]).push(s)
  try {
    const ctx = document.createElement('canvas').getContext('2d')!
    report.features = {
      canvasFilter: 'filter' in ctx,
      VideoEncoder: typeof VideoEncoder !== 'undefined',
      VideoDecoder: typeof VideoDecoder !== 'undefined',
      AudioEncoder: typeof AudioEncoder !== 'undefined',
      AudioDecoder: typeof AudioDecoder !== 'undefined',
      avc: await canEncodeVideo('avc').catch(() => false),
      hevc: await canEncodeVideo('hevc').catch(() => false),
      av1: await canEncodeVideo('av1').catch(() => false),
      vp9: await canEncodeVideo('vp9').catch(() => false),
      aac: await canEncodeAudio('aac').catch(() => false),
      opus: await canEncodeAudio('opus').catch(() => false),
    }

    newProject()
    useEditor.setState({ media: [] })
    placeGenerator({ type: 'gradient', color: '#1e3a8a', color2: '#10b981', text: '' }, 'Градиент', 0)
    const gen = useEditor.getState().doc.events[0]
    addFx([gen.id], 'brightness')
    const tone = sineWav(3, 440)
    await write(`${dir}/tone.wav`, new Uint8Array(await tone.arrayBuffer()))
    const [toneId] = await importPaths([`${dir}/tone.wav`])
    {
      // Та же очередь, что в плеере, но без вывода звука на динамики. Проверяем каждый отсчёт на стыке окон.
      const { PreviewAudio } = await import('@/engine/previewAudio')
      const { makeEvent } = await import('@/store/editor')
      const sr = 48000
      const length = 7
      // Начало второго окна имеет другую фазу: случайный повтор первых шести секунд заметен.
      const tone = sineWav(length, 443.375, sr)
      await write(`${dir}/preview.wav`, new Uint8Array(await tone.arrayBuffer()))
      const [id] = await importPaths([`${dir}/preview.wav`])
      const ctx = new OfflineAudioContext(2, sr * length, sr)
      const queue = new PreviewAudio(ctx)
      const doc = useEditor.getState().doc
      const trackId = doc.tracks.find((tr) => tr.kind === 'audio')!.id
      const clip = makeEvent({ mediaId: id, trackId, kind: 'audio', start: 0, length })
      const testDoc = { ...doc, events: [clip] }
      const sync = (t: number) => queue.sync(testDoc, t, t, 1, Infinity, () => ctx.destination)
      const stale = sync(0)
      queue.stop()
      await Promise.all([stale, sync(0), sync(0), sync(0.3), sync(5.5)])
      const rendered = await ctx.startRendering()
      const samples = new Int16Array(await tone.arrayBuffer(), 44)
      let error = 0
      for (let c = 0; c < 2; c++) {
        const channel = rendered.getChannelData(c)
        for (let i = 0; i < channel.length; i++) error = Math.max(error, Math.abs(channel[i] - samples[2 * i + c] / 32768))
      }
      step(`превью звука: один клип, стоп и повторный пуск, стык на 6 с, макс. ошибка ${error.toFixed(6)}`)
      if (!(error < 0.001)) throw new Error('звук превью отличается от исходника')

      // Проверяем также распространённую пару 44,1 кГц у музыки и 48 кГц у проекта.
      const music = sineWav(length, 443.375, 44100)
      await write(`${dir}/music.wav`, new Uint8Array(await music.arrayBuffer()))
      const [musicId] = await importPaths([`${dir}/music.wav`, `${dir}/music.wav`])
      if (!musicId || useEditor.getState().media.filter((m) => m.path === `${dir}/music.wav`).length !== 1) throw new Error('Ошибка повторного импорта музыки')
      const musicDoc = { ...testDoc, events: [{ ...clip, mediaId: musicId }] }
      const converted = new OfflineAudioContext(2, length * sr, sr)
      const musicPreview = new PreviewAudio(converted)
      for (const t of [0, 5.5]) await musicPreview.sync(musicDoc, t, t, 1, Infinity, () => converted.destination)
      const wave = (await converted.startRendering()).getChannelData(0)
      let seam = 0
      for (let i = 6 * sr - 2400; i < 6 * sr + 2400; i++) seam = Math.max(seam, Math.abs(wave[i] - wave[i - 1]))
      const max = Math.max(...wave.subarray(6 * sr, 6 * sr + 2400))
      step(`превью музыки: 44100 → 48000 Гц, пик ${max.toFixed(4)}, макс. скачок на стыке ${seam.toFixed(4)}`)
      if (!(max > 0.22 && max < 0.26 && seam < 0.04)) throw new Error('Разрыв при смене частоты звука')

      // Настоящие часы устройства, выход заглушён после измерителя.
      const live = new AudioContext()
      try {
        await Promise.race([live.resume(), new Promise((r) => setTimeout(r, 500))])
        if (live.state === 'running') {
          const preview = new PreviewAudio(live)
          const tap = live.createAnalyser()
          const silent = live.createGain()
          silent.gain.value = 0
          tap.connect(silent).connect(live.destination)
          const peak = () => {
            const values = new Float32Array(tap.fftSize)
            tap.getFloatTimeDomainData(values)
            return Math.max(...values)
          }
          const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
          await preview.prime(testDoc, 0)
          const start = live.currentTime
          await preview.sync(testDoc, 0, start, 1, Infinity, () => tap)
          await wait(250)
          const before = peak()
          await preview.sync(testDoc, live.currentTime - start, live.currentTime, 1, Infinity, () => tap)
          await wait(100)
          const after = peak()
          preview.stop()
          await wait(150)
          const stopped = peak()
          step(`аудиочасы: ${live.sampleRate} Гц, пик ${before.toFixed(4)} → ${after.toFixed(4)}, после стопа ${stopped.toFixed(4)}`)
          if (!(before > 0.22 && before < 0.26 && after > 0.22 && after < 0.26 && stopped < 0.001)) throw new Error('звук дублируется либо не останавливается')
        } else step('аудиочасы: WebKit ждёт жеста пользователя')
      } finally {
        await live.close()
      }
    }
    placeMedia(toneId, 0)
    {
      // эффекты: средняя яркость кадра с эффектом «Яркость ×1.3» и без него
      const { player } = await import("@/engine/player")
      const lum = () => {
        const c = document.createElement("canvas")
        player.render(c, { time: 1, size: { w: 160, h: 90 } })
        const d = c.getContext("2d")!.getImageData(0, 0, 160, 90).data
        let s = 0
        for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2]
        return s / (d.length / 4) / 3
      }
      const withFx = lum()
      const fx = useEditor.getState().doc.events.find((x) => x.id === gen.id)!.fx
      useEditor.setState((s) => ({ doc: { ...s.doc, events: s.doc.events.map((x) => (x.id === gen.id ? { ...x, fx: [] } : x)) } }))
      const noFx = lum()
      useEditor.setState((s) => ({ doc: { ...s.doc, events: s.doc.events.map((x) => (x.id === gen.id ? { ...x, fx } : x)) } }))
      step(`эффекты: яркость кадра ${noFx.toFixed(1)} → ${withFx.toFixed(1)} (×${(withFx / noFx).toFixed(2)})`)
      // маска Pan/Crop: эллипс в центре — угол кадра пустой, центр виден; с растушёвкой и инверсией
      const px = (x: number, y: number) => {
        const c = document.createElement("canvas")
        player.render(c, { time: 1, size: { w: 160, h: 90 } })
        const d = c.getContext("2d")!.getImageData(x, y, 1, 1).data
        return d[0] + d[1] + d[2]
      }
      const setPc = (panCrop: import("@/store/types").Keyframe[] | undefined) =>
        useEditor.setState((s) => ({ doc: { ...s.doc, events: s.doc.events.map((x) => (x.id === gen.id ? { ...x, panCrop } : x)) } }))
      setPc([{ t: 0, mask: "ellipse", maskX: 0.5, maskY: 0.5, maskW: 0.5, maskH: 0.5, maskFeather: 0.05 }])
      const mIn = px(80, 45), mOut = px(3, 3)
      setPc([{ t: 0, mask: "ellipse", maskInvert: true, maskX: 0.5, maskY: 0.5, maskW: 0.5, maskH: 0.5 }])
      const iIn = px(80, 45), iOut = px(3, 3)
      setPc(undefined)
      step(`маска: центр ${mIn}, угол ${mOut}; инверсия: центр ${iIn}, угол ${iOut}`)
      if (!(mIn > 0 && mOut === 0 && iIn === 0 && iOut > 0)) throw new Error("маска Pan/Crop не работает")
      // хромакей: зелёный фон становится прозрачным; цветокоррекция: экспозиция +1 осветляет кадр
      const setFx = (fx: import("@/store/types").Fx[]) =>
        useEditor.setState((s) => ({ doc: { ...s.doc, events: s.doc.events.map((x) => (x.id === gen.id ? { ...x, fx, gen: { ...x.gen!, type: "solid", color: "#00ff00" } } : x)) } }))
      const genBak = useEditor.getState().doc.events.find((x) => x.id === gen.id)!.gen
      setFx([{ id: "k", type: "chromakey", amount: 1, params: { key: "#00ff00", tolerance: 0.3, softness: 0.1 } }])
      const keyed = px(80, 45)
      setFx([])
      const green = px(80, 45)
      setFx([{ id: "c", type: "color", amount: 1, params: { exposure: -1 } }])
      const darker = px(80, 45)
      useEditor.setState((s) => ({ doc: { ...s.doc, events: s.doc.events.map((x) => (x.id === gen.id ? { ...x, fx, gen: genBak } : x)) } }))
      step(`хромакей: зелёный ${green} → ${keyed}; цветокоррекция −1 ст.: ${green} → ${darker}`)
      if (!(keyed === 0 && darker < green * 0.7)) throw new Error("хромакей или цветокоррекция не работают")
      // вложенный таймлайн: кадр не меняется после сворачивания
      const { nestSelected, undo: undoEd } = await import("@/store/editor")
      const before = lum()
      useEditor.setState({ selectedIds: [gen.id] })
      const nid = nestSelected("Самотест")
      const nested = lum()
      undoEd()
      step(`вложенный: яркость ${before.toFixed(1)} → ${nested.toFixed(1)}`)
      if (!nid || Math.abs(before - nested) > 1) throw new Error("вложенный таймлайн рисуется неверно")
      // режимы наложения: белый слой «Умножение» не меняет кадр, «Разница» с белым — инвертирует
      {
        const { placeGenerator: pg, updateTrack: ut, undo: un } = await import("@/store/editor")
        pg({ type: "solid", color: "#ffffff", color2: "#ffffff", text: "" }, "Белый", 0, "new:top")
        const wt = useEditor.getState().doc.tracks[0]
        ut(wt.id, { blend: "multiply" }, "умножение")
        const mul = lum()
        ut(wt.id, { blend: "difference" }, "разница")
        const diff = lum()
        un(); un(); un()
        step(`наложение: умножение на белый ${mul.toFixed(1)} (было ${before.toFixed(1)}), разница с белым ${diff.toFixed(1)}`)
        if (Math.abs(mul - before) > 1.5 || Math.abs(diff - (255 - before)) > 3) throw new Error("режимы наложения работают неверно")
      }
      // кэш превью: кадры строятся в память, совпадают с живым рендером и сбрасываются при правке
      const pc = await import("@/lib/previewCache")
      useEditor.setState({ timeSel: { start: 0, end: 2 } })
      const tc = performance.now()
      await pc.buildPreviewCache()
      const info = useEditor.getState().previewCache
      const bmp = pc.cachedFrame(1)
      const bsize = `${bmp?.width}×${bmp?.height}`
      const cc = document.createElement("canvas")
      cc.width = bmp?.width ?? 1
      cc.height = bmp?.height ?? 1
      cc.getContext("2d")!.drawImage(bmp!, 0, 0)
      const cd = cc.getContext("2d")!.getImageData(0, 0, cc.width, cc.height).data
      let cs = 0
      for (let i = 0; i < cd.length; i += 4) cs += cd[i] + cd[i + 1] + cd[i + 2]
      const cachedLum = cs / (cd.length / 4) / 3
      const { updateEvents: ue } = await import("@/store/editor")
      ue([gen.id], (x) => ({ ...x, level: 0.99 }), "правка")
      const cleared = useEditor.getState().previewCache === null && pc.cachedFrame(1) === null
      undoEd()
      useEditor.setState({ timeSel: null })
      step(`кэш превью: ${info?.end?.toFixed(2)} с за ${Math.round(performance.now() - tc)} мс, кадр ${bsize}, яркость ${cachedLum.toFixed(1)} (живой ${before.toFixed(1)}), сброс при правке ${cleared}`)
      if (!info || info.building || !bmp || !cleared || Math.abs(cachedLum - before) > 2) throw new Error("кэш превью работает неверно")
      // аудиоэффекты дорожки и громкость: лимитер с потолком −6 dBFS ограничивает пик; все эффекты строятся
      const { mixAudio } = await import("@/engine/export")
      const { measureLoudness } = await import("@/lib/loudness")
      const { defaultParams } = await import("@/lib/audiofx")
      const { updateTrack } = await import("@/store/editor")
      const atr = useEditor.getState().doc.tracks.find((x) => x.kind === "audio")!
      const peakOf = async () => {
        const b = (await mixAudio(0, 2.5, 48000, new AbortController().signal))!
        return measureLoudness([b.getChannelData(0), b.getChannelData(1)], 48000)
      }
      const dry = await peakOf()
      updateTrack(atr.id, { afx: [{ id: "l", type: "limiter", params: { ceiling: -6, gain: 12 } }] }, "лимитер")
      const lim = await peakOf()
      const all = (["eq", "highpass", "gate", "comp", "reverb", "delay"] as const).map((type, i) => ({ id: String(i), type, params: defaultParams(type) }))
      updateTrack(atr.id, { afx: all }, "все эффекты")
      const chain = await peakOf()
      updateTrack(atr.id, { afx: [] }, "без эффектов")
      step(`аудио: без эффектов ${dry.integrated.toFixed(1)} LUFS, пик ${dry.peak.toFixed(1)}; лимитер +12 дБ с потолком −6 → пик ${lim.peak.toFixed(1)}; цепочка из 6 эффектов → ${chain.integrated.toFixed(1)} LUFS`)
      if (!(lim.peak < -4.5 && lim.peak > dry.peak && Number.isFinite(chain.integrated) && chain.integrated < 0)) throw new Error("аудиоэффекты работают неверно")
    }
    step(`проект: ${useEditor.getState().doc.events.length} событий, конец ${projectEnd().toFixed(2)} с`)

    const t0 = performance.now()
    const { exportJurasCodec: ejc } = await import('@/engine/export')
    const a = await ejc(
      { preset: 'h264', quality: 'medium', scale: 0.5, range: { start: 0, end: 3 }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
      `${dir}/selftest-h264.mp4`,
    )
    step(`h264 (нативно): ${a.bytes} байт, режим ${a.mode}, за ${Math.round(performance.now() - t0)} мс`)
    // VP9 через движок окна: файл пишется на диск частями
    const tv = performance.now()
    const vbytes = await exportProject(
      { preset: 'vp9', quality: 'medium', scale: 0.5, range: { start: 0, end: 3 }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
      `${dir}/selftest-vp9.webm`,
    )
    step(`vp9 (потоково): ${vbytes} байт за ${Math.round(performance.now() - tv)} мс`)

    // переимпорт — проверка декода видео в WebKit и рендера с реальным видеоисточником
    newProject()
    const [vid] = await importPaths([`${dir}/selftest-h264.mp4`])
    const m = useEditor.getState().media.find((x) => x.id === vid)
    step(`переимпорт: ${m?.status}, ${m?.width}×${m?.height}, ${m?.duration?.toFixed(2)} с, звук ${m?.hasAudio}`)
    placeMedia(vid, 0)
    {
      const { invoke } = await import('@tauri-apps/api/core')
      const { batchPaths } = await import('@/lib/saveFile')
      const path = `${dir}/preserved.mp4`
      await write(path, new TextEncoder().encode('keep'))
      const doc = useEditor.getState().doc
      const broken = { ...doc, events: doc.events.map(e => ({ ...e, mediaId: 'missing', name: 'missing.mov' })) }
      const signal = new AbortController().signal
      const err = await ejc({
        preset: 'h264', quality: 'medium', scale: 0.5, range: { start: 0, end: 1 }, audio: true,
        doc: broken, signal, onProgress: () => {},
      }, path).then(() => '', String)
      const saved = await invoke<string>('read_text', { path })
      if (!err.includes('missing.mov') || saved !== 'keep') throw new Error('Сбой защиты результата при отсутствии исходника')
      const files = await batchPaths(dir, ['preserved.mp4', 'preserved.mp4'], signal)
      if (files[0] !== `${dir}/preserved (2).mp4` || files[1] !== `${dir}/preserved (3).mp4`) throw new Error('Совпали имена файлов')
      step('защита экспорта: отсутствующий исходник обнаружен, старый файл сохранён, пакет получил номера 2 и 3')
    }
    {
      const { player } = await import('@/engine/player')
      const { setCursor } = await import('@/store/editor')
      const state = useEditor.getState
      const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      const reach = async (target: number) => {
        for (let i = 0; i < 80 && state().cursor < target; i++) await wait(25)
        if (state().cursor < target || !state().playing) throw new Error('Воспроизведение остановилось')
      }
      const { masterMute, loop } = state()
      useEditor.setState({ masterMute: true, loop: false })
      try {
        if (state().doc.events.filter((e) => e.kind === 'audio').length !== 1) throw new Error('У одного видео должна быть одна звуковая дорожка')
        player.play()
        await reach(0.15)
        setCursor(2)
        setCursor(0.5)
        setCursor(1)
        await reach(1.15)
        player.pause()
        const paused = state().cursor
        await wait(100)
        if (paused !== state().cursor || state().playing || paused >= 2) throw new Error('Неверный курсор после паузы')
        player.play()
        player.stop()
        await wait(100)
        if (state().cursor !== paused || state().playing) throw new Error('Отложенный запуск после остановки')
        await player.prepareRecording()
        const end = projectEnd()
        player.playRecording(end)
        await reach(end + 0.35)
        player.stop()
        if (state().cursor !== end) throw new Error('Сброс курсора при записи с конца проекта')
        step('управление плеером: 1 видео со звуком, 3 перемотки, пауза, быстрый старт/стоп, запись за границей проекта без включения микрофона')
      } finally {
        player.stop()
        useEditor.setState({ masterMute, loop })
        setCursor(0)
      }
    }
    const t1 = performance.now()
    const b = await ejc(
      { preset: 'hevc', quality: 'medium', scale: 0.5, range: { start: 0, end: projectEnd() }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
      `${dir}/selftest-hevc.mp4`,
    )
    const [vp] = await importPaths([`${dir}/selftest-vp9.webm`])
    const vm = useEditor.getState().media.find((x) => x.id === vp)
    step(`hevc из видеоисточника: ${b.bytes} байт, режим ${b.mode}, за ${Math.round(performance.now() - t1)} мс; vp9 открывается: ${vm?.status}, ${vm?.duration?.toFixed(2)} с, звук ${vm?.hasAudio}`)
    if (vm?.status !== 'ready') throw new Error('VP9 не открывается')
    {
      const { decodeWithWebCodecs } = await import('@/engine/audio')
      const audio = await decodeWithWebCodecs(new OfflineAudioContext(2, 1, 48000), vm.url!, 1.25, 0.5)
      const peak = audio && Math.max(...audio.getChannelData(0).subarray(0, 24000))
      step(`звук WebM: резервный декодер, пик ${peak?.toFixed(4)}`)
      if (!peak || peak < 0.1) throw new Error('Не декодируется звук WebM')
    }
    {
      // jurasCodec: тот же таймлайн → MP4 через нативный кодировщик → повторный импорт
      const { exportJurasCodec } = await import('@/engine/export')
      const t2 = performance.now()
      const jc = await exportJurasCodec(
        { preset: 'jurascodec', quality: 'high', scale: 1, range: { start: 0, end: projectEnd() }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
        `${dir}/selftest-jurascodec.mp4`,
      )
      const [jid] = await importPaths([`${dir}/selftest-jurascodec.mp4`])
      const jm = useEditor.getState().media.find((x) => x.id === jid)
      step(`jurasCodec: ${jc.bytes} байт, ${jc.frames} кадров, режим ${jc.mode}, ${Math.round(performance.now() - t2)} мс; открывается: ${jm?.status}, ${jm?.width}×${jm?.height}, ${jm?.duration?.toFixed(2)} с, звук ${jm?.hasAudio}`)
    }
    {
      // умный рендер: 4 склейки 1080p без обработки — прямой путь против сборки каждого кадра в окне
      const ex = await import('@/engine/export')
      const { placeMedia: pm2 } = await import('@/store/editor')
      const [sid] = await importPaths([`${dir}/selftest-jurascodec.mp4`])
      const saved = { doc: useEditor.getState().doc, project: useEditor.getState().project }
      useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 1920, height: 1080, fps: 30 } }))
      for (let k = 0; k < 4; k++) pm2(sid, k * 3)
      // титр поверх видео: статичный кусок + появление (фейд) — проверка слоя поверх прямого пути
      const { placeGenerator: pgen, updateEvents: uev } = await import('@/store/editor')
      pgen({ type: 'text', color: '#ffffff', color2: '#000000', text: 'Титр поверх', box: true }, 'Титр', 2, 'new:top')
      const title = useEditor.getState().doc.events.find((e) => e.gen?.type === 'text')!
      uev([title.id], (e) => ({ ...e, length: 6, fadeIn: 0.5 }), 'фейд')
      // обработка нижнего видео: цветокоррекция + яркость, наезд камеры (Pan/Crop), появление + обрезка + размытие
      const clips = useEditor.getState().doc.events.filter((e) => e.mediaId === sid && e.kind === 'video').sort((x, y) => x.start - y.start)
      const curves0 = JSON.stringify({ m: [[0, 0], [0.25, 0.21], [0.75, 0.8], [1, 1]] })
      uev([clips[1].id], (e) => ({ ...e, fx: [{ id: 'c', type: 'color', amount: 1, params: { exposure: 0.4, temperature: 0.3, saturation: 1.4, contrast: 1.1 } }, { id: 'b', type: 'brightness', amount: 1.1 }, { id: 'gr', type: 'grade', amount: 0.9, params: { liftX: -0.42, liftY: -0.15, gainX: 0.25, gainY: 0.16, contrast: 1.1, vib: 0.15, matte: 0.03, pts: curves0 } }] as import('@/store/types').Fx[] }), 'цвет')
      uev([clips[2].id], (e) => ({ ...e, panCrop: [{ t: 0, x: 0, y: 0, scale: 1, rotation: 0 }, { t: 3, x: 0.1, y: -0.05, scale: 1.5, rotation: 3 }] }), 'наезд')
      uev([clips[3].id], (e) => ({ ...e, fadeIn: 1, level: 0.85, fx: [{ id: 'bl', type: 'blur', amount: 3 }], panCrop: [{ t: 0, x: 0, y: 0, scale: 1, rotation: 0, cropL: 0.1, cropR: 0.1 }] }), 'появление')
      // кроссфейд: второй клип заходит на первый на 0,5 с; видео «с телефона» (поворот 90° в файле) в конце
      uev([clips[1].id], (e) => ({ ...e, start: 2.5 }), 'кроссфейд')
      const [rid] = await importPaths([`${dir}/rotated.mov`]).catch(() => [] as string[])
      if (rid) pm2(rid, 12, clips[0].trackId)
      // HDR-ролик (HLG, BT.2020): кодировщик переводит его в SDR сам
      const [hid] = await importPaths([`${dir}/hlg.mov`]).catch(() => [] as string[])
      if (hid) pm2(hid, rid ? 15 : 12, clips[0].trackId)
      // хромакей + маска с растушёвкой, переход «шторка», переход «диафрагма» — тоже через кодировщик
      for (const at of [18, 21, 24]) pm2(sid, at, clips[0].trackId)
      const extra = useEditor.getState().doc.events.filter((e) => e.mediaId === sid && e.kind === 'video' && e.start >= 17.9).sort((x, y) => x.start - y.start)
      uev([extra[0].id], (e) => ({
        ...e,
        fx: [{ id: 'k', type: 'chromakey', amount: 1, params: { key: '#10b981', tolerance: 0.06, softness: 0.08, spill: 0.4 } }],
        panCrop: [{ t: 0, x: 0, y: 0, scale: 1, rotation: 0, mask: 'ellipse', maskX: 0.5, maskY: 0.5, maskW: 0.7, maskH: 0.6, maskFeather: 0.05 }],
      }), 'хромакей и маска')
      // кривые (S-кривая + тёплый красный) и 3D LUT из файла .cube (тёплый «киношный» тон)
      {
        const lines = ['TITLE "selftest warm"', 'LUT_3D_SIZE 17']
        for (let b = 0; b < 17; b++)
          for (let g = 0; g < 17; g++)
            for (let r = 0; r < 17; r++) {
              const R = r / 16, G = g / 16, B = b / 16
              lines.push(`${Math.min(1, R * 1.1 + 0.03).toFixed(5)} ${(G * 0.95 + 0.02).toFixed(5)} ${(B * 0.8).toFixed(5)}`)
            }
        await write(`${dir}/warm.cube`, new TextEncoder().encode(lines.join('\n')))
      }
      const curves = JSON.stringify({ m: [[0, 0], [0.25, 0.18], [0.75, 0.84], [1, 1]], r: [[0, 0], [0.5, 0.58], [1, 1]], g: [[0, 0], [1, 1]], b: [[0, 0], [1, 1]] })
      uev([extra[1].id], (e) => ({ ...e, fadeIn: 1.5, fadeInType: 'wipe', fx: [{ id: 'cv', type: 'curves', amount: 1, params: { pts: curves } }] }), 'шторка')
      uev([extra[2].id], (e) => ({ ...e, fadeOut: 1.5, fadeOutType: 'iris', fx: [{ id: 'lt', type: 'lut', amount: 0.9, params: { file: `${dir}/warm.cube` } }] }), 'диафрагма')
      // слайд-шоу: фото с наездом камеры (кодировщик читает фото сам), затем титр на чёрном (рисуется один раз)
      {
        const c = document.createElement('canvas')
        c.width = 1600
        c.height = 1200
        const g = c.getContext('2d')!
        const grd = g.createRadialGradient(800, 600, 50, 800, 600, 900)
        grd.addColorStop(0, '#f6c453')
        grd.addColorStop(1, '#5b2a86')
        g.fillStyle = grd
        g.fillRect(0, 0, 1600, 1200)
        g.fillStyle = '#fff'
        for (let k = 0; k < 40; k++) g.fillRect(100 + k * 35, 300 + ((k * 97) % 600), 12, 12)
        const png = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
        await write(`${dir}/photo.png`, new Uint8Array(await png!.arrayBuffer()))
      }
      const [pid] = await importPaths([`${dir}/photo.png`])
      for (let q = 0; q < 50 && useEditor.getState().media.find((m) => m.id === pid)?.width === 0; q++) await new Promise((r) => setTimeout(r, 50))
      pm2(pid, 27, clips[0].trackId)
      const photo = useEditor.getState().doc.events.find((e) => e.mediaId === pid)!
      uev([photo.id], (e) => ({
        ...e,
        length: 4,
        panCrop: [{ t: 0, x: 0, y: 0, scale: 1, rotation: 0 }, { t: 4, x: -0.05, y: 0.03, scale: 1.3, rotation: 0 }],
        // цветовые колёса + цветокоррекция с ключами (экспозиция 0 → 1 за 4 с) — эффект меняется в каждом кадре
        fx: [
          { id: 'w', type: 'wheels', amount: 1, params: { gainX: 0.6, gainY: 0.2, gainL: 0.1, liftX: -0.4, liftY: -0.3, liftL: 0.05 } },
          { id: 'c', type: 'color', amount: 1, params: { exposure: 0 }, keys: [{ t: 0, amount: 1, params: { exposure: 0 } }, { t: 4, amount: 1, params: { exposure: 1 } }] },
        ] as import('@/store/types').Fx[],
      }), 'кен бёрнс')
      pgen({ type: 'text', color: '#ffffff', color2: '#000000', text: 'Конец', box: false }, 'Конец', 31, clips[0].trackId)
      const fin = useEditor.getState().doc.events.find((e) => e.gen?.text === 'Конец')!
      uev([fin.id], (e) => ({ ...e, length: 3, gen: { ...e.gen!, anim: 'slide', animDur: 1 } }), 'титр в конце')
      const end = projectEnd()
      const t0r = performance.now()
      const fast = await ex.exportJurasCodec(
        { preset: 'jurascodec', quality: 'high', scale: 1, range: { start: 0, end }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
        `${dir}/selftest-direct.mp4`,
      )
      const fastFps = fast.frames / ((performance.now() - t0r) / 1000)
      const direct = ex.directFrames
      const overlays = ex.overlayRenders
      const stills = ex.stillRenders
      const [did] = await importPaths([`${dir}/selftest-direct.mp4`])
      const dm = useEditor.getState().media.find((x) => x.id === did)
      // эталон — тот же кадр, собранный в окне программы; сравнение уменьшенных кадров (480×270)
      const { ALL_FORMATS, Input, BlobSource, VideoSampleSink } = await import('mediabunny')
      const { convertFileSrc } = await import('@tauri-apps/api/core')
      const blob = await (await fetch(convertFileSrc(`${dir}/selftest-direct.mp4`))).blob()
      const vtrack = await new Input({ source: new BlobSource(blob), formats: ALL_FORMATS }).getPrimaryVideoTrack()
      const sink = new VideoSampleSink(vtrack!)
      const small = (draw: (g: CanvasRenderingContext2D) => void) => {
        const c = document.createElement('canvas')
        c.width = 480
        c.height = 270
        const g = c.getContext('2d')!
        draw(g)
        return g.getImageData(0, 0, 480, 270).data
      }
      const big = document.createElement('canvas')
      const refFrames = await ex.openFrameSources(0, end)
      const results: Record<string, number> = {}
      const points: [string, number][] = [
        ['чистое', 1], ['кроссфейд', 2.75], ['цвет', 4.0], ['титр', 4.5], ['наезд', 7.5], ['появление+обрезка+размытие', 9.4],
        ...(rid ? ([['повёрнутое', 13.5]] as [string, number][]) : []),
        ['хромакей+маска', 19.5], ['шторка', 21.7], ['кривые', 23.0], ['LUT', 24.5], ['диафрагма', 26.0], ['фото с наездом, колёса, ключи', 29.0], ['фото: ключи эффекта', 30.5], ['титр: анимация', 31.5], ['титр на чёрном', 32.5],
      ]
      for (const [name, ts] of points) {
        const t = Math.round(ts * 30) / 30 + 1 / 60
        await ex.renderFrame(big, refFrames, t, 1920, 1080)
        const a = small((g) => g.drawImage(big, 0, 0, 480, 270))
        const smp = await sink.getSample(t)
        const b = small((g) => smp!.draw(g, 0, 0, 480, 270))
        smp!.close()
        let d = 0
        for (let q = 0; q < a.length; q += 4) d += Math.abs(a[q] - b[q]) + Math.abs(a[q + 1] - b[q + 1]) + Math.abs(a[q + 2] - b[q + 2])
        results[name] = d / (a.length / 4) / 3
        if (results[name] > 4) {
          // расхождение — оба кадра картинками для разбора
          for (const [tag, px] of [['ref', a], ['out', b]] as const) {
            const c = document.createElement('canvas')
            c.width = 480
            c.height = 270
            c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(px), 480, 270), 0, 0)
            const png = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
            if (png) await write(`${dir}/diff-${tag}-${ts}.png`, new Uint8Array(await png.arrayBuffer()))
          }
        }
      }
      for (const f of refFrames.values()) f.close()
      // пропавший файл LUT: рендер должен остановиться с понятной ошибкой, а не выпустить ролик без цвета
      uev([extra[2].id], (e) => ({ ...e, fx: e.fx.map((f) => (f.type === 'lut' ? { ...f, params: { file: `${dir}/нет-такого.cube` } } : f)) }), 'пропавший LUT')
      let lutErr = ''
      await ex
        .exportJurasCodec(
          { preset: 'jurascodec', quality: 'low', scale: 0.25, range: { start: 24, end: 25 }, audio: false, signal: new AbortController().signal, onProgress: () => {} },
          `${dir}/selftest-nolut.mp4`,
        )
        .catch((e) => (lutErr = (e as Error).message))
      step(`пропавший LUT: ${lutErr || 'ошибки нет!'}`)
      if (!lutErr.includes('нет-такого.cube')) throw new Error('Не обнаружен отсутствующий LUT')
      // стабилизация: «дрожащий» ролик с известными смещениями кадров — после компенсации дрожание почти исчезает
      const [shk] = await importPaths([`${dir}/shake.mp4`]).catch(() => [] as string[])
      if (shk) {
        useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 1280, height: 720, fps: 30 } }))
        pm2(shk, 0)
        const sev = useEditor.getState().doc.events.find((e) => e.mediaId === shk && e.kind === 'video')!
        useEditor.setState({ selectedIds: [sev.id] })
        const { stabilizeSelected } = await import('@/lib/stabilize')
        await stabilizeSelected()
        const keys = useEditor.getState().doc.events.find((e) => e.id === sev.id)!.panCrop ?? []
        const off = (i: number) => [Math.trunc(12 * Math.sin(i * 1.7)), Math.trunc(8 * Math.cos(i * 2.3))]
        const pos = keys.filter((k) => k.x !== undefined).map((k, i) => [off(i)[0] - off(0)[0] + k.x! * 1280, off(i)[1] - off(0)[1] + k.y! * 720])
        const spread = (a: number[]) => Math.max(...a) - Math.min(...a)
        const rawSpread = spread(Array.from({ length: pos.length }, (_, i) => off(i)[0]))
        const fixed = spread(pos.slice(30, 60).map((p) => p[0]))
        step(`стабилизация: ключей ${keys.length}, увеличение ${Math.round((keys[0]?.scale ?? 1) * 100)}%, размах дрожания по X ${rawSpread} → ${fixed.toFixed(1)} пикс.`)
        if (!(keys.length > 60 && fixed < rawSpread / 3)) throw new Error('стабилизация не работает')
      }
      // реверс и кривая скорости: рендер идёт, длина файла верная
      if (shk) {
        const rev = useEditor.getState().doc.events.find((e) => e.mediaId === shk && e.kind === 'video')!
        uev([rev.id], (e) => ({ ...e, panCrop: undefined, reverse: true, length: 2 }), 'реверс')
        const tr0 = performance.now()
        await ex.exportJurasCodec(
          { preset: 'jurascodec', quality: 'low', scale: 0.25, range: { start: 0, end: 2 }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
          `${dir}/selftest-reverse.mp4`,
        )
        uev([rev.id], (e) => ({ ...e, reverse: false, speedEnv: [{ t: 0, v: 0.5 }, { t: 2, v: 2 }] }), 'кривая скорости')
        await ex.exportJurasCodec(
          { preset: 'jurascodec', quality: 'low', scale: 0.25, range: { start: 0, end: 2 }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
          `${dir}/selftest-speed.mp4`,
        )
        const [r1, r2] = await importPaths([`${dir}/selftest-reverse.mp4`, `${dir}/selftest-speed.mp4`])
        const d1 = mediaById(r1)?.duration ?? 0
        const d2 = mediaById(r2)?.duration ?? 0
        step(`реверс и кривая скорости: ${d1.toFixed(2)} с и ${d2.toFixed(2)} с за ${((performance.now() - tr0) / 1000).toFixed(1)} с`)
        if (Math.abs(d1 - 2) > 0.1 || Math.abs(d2 - 2) > 0.1) throw new Error('реверс или кривая скорости рендерятся неверно')
      }
      // автосубтитры: речь синтезированного файла распознаётся на этом Mac и становится фразами на дорожке
      const [spk] = await importPaths([`${dir}/speech.wav`]).catch(() => [] as string[])
      if (spk) {
        useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 1280, height: 720, fps: 30 } }))
        pm2(spk, 1)
        const aev = useEditor.getState().doc.events.find((e) => e.mediaId === spk)!
        useEditor.setState({ selectedIds: [aev.id] })
        const ts0 = performance.now()
        const { autoSubtitlesSelected } = await import('@/lib/subtitles')
        const why = await autoSubtitlesSelected()
        const subs = useEditor.getState().doc.events.filter((e) => e.gen?.type === 'text')
        const txt = subs.map((e) => (e.gen as { text?: string }).text ?? '').join(' | ').replace(/\n/g, ' ')
        step(`автосубтитры: ${subs.length} фраз за ${((performance.now() - ts0) / 1000).toFixed(1)} с (${why}), начало ${subs[0]?.start.toFixed(2)} с: «${txt}»`)
        if (!subs.length || !/провер/i.test(txt) || (subs[0]?.start ?? 0) < 0.95) throw new Error('автосубтитры не работают')
      }
      // HDR 10 бит: HLG-ролик без обработки уходит в файл с пометкой HLG (BT.2020)
      const [hlgId] = await importPaths([`${dir}/hlg.mov`]).catch(() => [] as string[])
      if (hlgId) {
        useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 1280, height: 720, fps: 30 } }))
        pm2(hlgId, 0)
        const th = performance.now()
        const rh = await ex.exportJurasCodec(
          { preset: 'jurascodec', quality: 'low', scale: 0.5, range: { start: 0, end: 1 }, audio: false, hdr: 'hlg', signal: new AbortController().signal, onProgress: () => {} },
          `${dir}/selftest-hdr.mp4`,
        )
        const { invoke } = await import('@tauri-apps/api/core')
        const pr = await invoke<[number, number, boolean, number[], boolean]>('jc_probe', { path: `${dir}/selftest-hdr.mp4` })
        step(`HDR 10 бит: ${pr[0]}×${pr[1]}, HDR-пометка ${pr[4]}, прямых кадров ${ex.directFrames}/${rh.frames} за ${((performance.now() - th) / 1000).toFixed(1)} с`)
        if (!pr[4] || ex.directFrames < rh.frames * 0.9) throw new Error('вывод HDR не работает')
      }
      // GPU-превью: та же цепочка эффектов на видеокарте и на процессоре даёт ту же картинку
      {
        const { applyFxGpu } = await import('@/lib/gpufx')
        const { applyFxPixels } = await import('@/lib/pixelfx')
        const mk = () => {
          const c = document.createElement('canvas')
          c.width = 640
          c.height = 360
          const g = c.getContext('2d', { willReadFrequently: true })!
          const gr = g.createLinearGradient(0, 0, 640, 360)
          gr.addColorStop(0, '#102030')
          gr.addColorStop(0.5, '#20c040')
          gr.addColorStop(1, '#f0e0d0')
          g.fillStyle = gr
          g.fillRect(0, 0, 640, 360)
          g.fillStyle = '#c03020'
          g.fillRect(200, 100, 160, 120)
          return c
        }
        const chain: import('@/store/types').Fx[] = [
          { id: 'g1', type: 'brightness', amount: 1.2 },
          { id: 'g2', type: 'saturate', amount: 1.4 },
          { id: 'g3', type: 'color', amount: 1, params: { exposure: 0.3, temperature: 0.2, tint: 0, lift: 0.05, gamma: 1.1, gain: 1, contrast: 1.1, saturation: 1.2 } },
          { id: 'g4', type: 'lut', amount: 0.8, params: { file: `${dir}/warm.cube` } },
          { id: 'g5', type: 'blur', amount: 3 },
          { id: 'g6', type: 'chromakey', amount: 1, params: { key: '#00ff00', tolerance: 0.25, softness: 0.1, spill: 0.5 } },
        ]
        const a = mk()
        const b = mk()
        const tg = performance.now()
        const okG = applyFxGpu(a, chain, 1)
        const msG = performance.now() - tg
        const tc = performance.now()
        applyFxPixels(b, chain, 1)
        const msC = performance.now() - tc
        const da = a.getContext('2d')!.getImageData(0, 0, 640, 360).data
        const db = b.getContext('2d')!.getImageData(0, 0, 640, 360).data
        let d = 0
        for (let i = 0; i < da.length; i += 4) d += Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]) + Math.abs(da[i + 3] - db[i + 3])
        d /= (da.length / 4) * 4
        step(`GPU-превью: ${okG ? 'видеокарта' : 'нет'}, ${msG.toFixed(1)} мс против ${msC.toFixed(1)} мс на процессоре, отличие ${d.toFixed(2)} из 255`)
        if (!okG || d > 3) throw new Error('GPU-превью расходится с процессором')
      }
      // Студия Shorts: ролик 9:16 из отрезка таймлайна (заполнить и размытый фон), документ проекта после рендера прежний
      if (shk) {
        useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 1280, height: 720, fps: 30 } }))
        pm2(shk, 0)
        const sh = await import('@/lib/shorts')
        const c1 = { ...sh.newShort(0.5, 2.5, 1), focus: -0.6 }
        const c2 = { ...sh.newShort(0.5, 2.5, 2), mode: 'blur' as const }
        useEditor.setState((st) => ({ doc: { ...st.doc, shorts: [c1, c2] } }))
        const before = useEditor.getState().doc
        const ts = performance.now()
        const r1 = await sh.renderShort(c1, `${dir}/selftest-short1.mp4`, 'medium', () => {}, new AbortController().signal)
        const r2 = await sh.renderShort(c2, `${dir}/selftest-short2.mp4`, 'medium', () => {}, new AbortController().signal)
        const { invoke } = await import('@tauri-apps/api/core')
        const p1 = await invoke<[number, number, boolean, number[], boolean]>('jc_probe', { path: `${dir}/selftest-short1.mp4` })
        const p2 = await invoke<[number, number, boolean, number[], boolean]>('jc_probe', { path: `${dir}/selftest-short2.mp4` })
        const restored = useEditor.getState().doc === before
        step(`Студия Shorts: ${p1[0]}×${p1[1]} (${r1.frames} кадров) и ${p2[0]}×${p2[1]} (${r2.frames}), за ${((performance.now() - ts) / 1000).toFixed(1)} с, проект возвращён: ${restored}`)
        if (p1[0] !== 1080 || p1[1] !== 1920 || p2[1] !== 1920 || r1.frames !== 60 || !restored) throw new Error('Студия Shorts рендерит неверно')
        // этапы 2–5: авто-кадр, субтитры из речи ролика, баннер со стоп-кадром (ролик удлиняется), подсказка фрагментов
        if (spk) pm2(spk, 0)
        const end = Math.min(4, (await import('@/store/editor')).projectEnd())
        const c3base = { ...sh.newShort(0, end, 3), name: 'Полный' }
        const tt = performance.now()
        const track = await sh.analyzeTrack(c3base)
        const msT = performance.now() - tt
        const tr = await sh.transcribeShort(c3base, new AbortController().signal).catch((e) => ({ phrases: [], text: String(e) }))
        // озвучка рекламы голосом Mac (без интернета): файл в медиатеке, длительность рекламы — под голос
        const vo = await sh.genVoice('Скидка тридцать процентов, ссылка в описании.', 'mac')
        const [voId] = await importPaths([vo.path])
        for (let i = 0; i < 100 && mediaById(voId)?.status !== 'ready'; i++) await new Promise((r) => setTimeout(r, 50))
        const c3 = { ...c3base, track, subs: tr.phrases, subStyle: 'pill' as const, banner: { ...sh.newBanner(c3base), at: 1, dur: Math.ceil(vo.dur + 0.6), title: 'Скидка 30%', subtitle: 'только сегодня', cta: 'Ссылка в описании', paid: true, voice: { text: '…', engine: 'mac' as const, mediaId: voId } } }
        step(`озвучка рекламы: ${vo.dur.toFixed(2)} с, в медиатеке ${mediaById(voId)?.status}`)
        if (!(vo.dur > 1) || !sh.shortDoc(useEditor.getState().doc, c3, 1280, 720).events.some((e) => e.mediaId === voId)) throw new Error('озвучка рекламы не попала в ролик')
        const d3 = sh.shortDoc(useEditor.getState().doc, c3, 1280, 720)
        const r3 = await sh.renderShort(c3, `${dir}/selftest-short3.mp4`, 'medium', () => {}, new AbortController().signal)
        const c4 = { ...c3, id: 'c4', subStyle: 'yellow' as const, banner: { ...c3.banner, layout: 'bar' as const, freeze: false, voice: undefined } }
        const r4 = await sh.renderShort(c4, `${dir}/selftest-short4.mp4`, 'medium', () => {}, new AbortController().signal)
        if (r4.frames !== Math.round(sh.shortLength(c4) * 30)) throw new Error(`плашка рекламы: кадров ${r4.frames}, пауза видео не сработала`)
        const fr = sh.pickFragments([...Array(300)].map((_, i) => (i % 100 < 8 ? 0.001 : 0.3)), 0.1, 30, 3)
        step(`Студия Shorts 2–5: авто-кадр ${track.length} ключей за ${(msT / 1000).toFixed(1)} с, субтитры «${tr.text}» (${tr.phrases.length} фраз), событий в ролике ${d3.events.length}, кадров ${r3.frames} (ждём ${Math.round(sh.shortLength(c3) * 30)}), фрагменты ${JSON.stringify(fr.map((f) => [+f.start.toFixed(1), +f.end.toFixed(1)]))}`)
        if (Math.abs(r3.frames - Math.round(sh.shortLength(c3) * 30)) > 1 || !d3.events.some((e) => e.rate === 1e-6) || (spk && !tr.phrases.length) || !fr.length) throw new Error('Студия Shorts 2–5 работает неверно')
      }
      // окно цветокоррекции: пресеты заменяют друг друга, а не накладываются
      {
        useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 640, height: 360, fps: 30 } }))
        placeGenerator({ type: 'gradient', color: '#c0392b', color2: '#2980b9', text: '' }, 'Цвет', 0)
        const gev = useEditor.getState().doc.events[0]
        useEditor.setState({ selectedIds: [gev.id], cursor: 1 })
        const cp = await import('@/store/colorPage')
        const { GRADE_PRESETS } = await import('@/lib/grade')
        cp.useColorPage.setState({ open: true })
        await new Promise((r) => setTimeout(r, 600))
        const btn = (hint: string) => [...document.querySelectorAll('button')].find((b) => b.title === hint) as HTMLButtonElement | undefined
        const A = GRADE_PRESETS.find((x) => x.id === 'night')!
        const B = GRADE_PRESETS.find((x) => x.id === 'golden')!
        btn(A.hint)?.click()
        await new Promise((r) => setTimeout(r, 200))
        btn(B.hint)?.click()
        await new Promise((r) => setTimeout(r, 400))
        const ev2 = useEditor.getState().doc.events.find((x) => x.id === gev.id)!
        const grades = ev2.fx.filter((f) => f.type === 'grade')
        const same = JSON.stringify(Object.entries(grades[0]?.params ?? {}).sort()) === JSON.stringify(Object.entries(B.p).sort())
        // плитки пресетов не перекрываются
        const tiles = [...document.querySelectorAll('button')].filter((b) => GRADE_PRESETS.some((x) => x.hint === b.title)).map((b) => b.getBoundingClientRect())
        let overlap = 0
        for (let i = 0; i < tiles.length; i++)
          for (let j = i + 1; j < tiles.length; j++) {
            const p = tiles[i]
            const q = tiles[j]
            if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) overlap++
          }
        // кадр превью после второго пресета = исходник + только второй пресет
        const pv = (bypass: boolean) => {
          const c = document.createElement('canvas')
          pf.setGradeBypass(bypass)
          try {
            player.render(c, { size: { w: 128, h: 72 } })
          } finally {
            pf.setGradeBypass(false)
          }
          return c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, 128, 72).data
        }
        const pf = await import('@/lib/pixelfx')
        const { player } = await import('@/engine/player')
        const { applyGradeData } = await import('@/lib/grade')
        const { lutSample } = await import('@/lib/curves')
        const got = pv(false)
        const want = pv(true)
        applyGradeData(want, { params: B.p as Record<string, number | string>, amount: 1 }, lutSample)
        let pd = 0
        for (let i = 0; i < got.length; i += 4) pd += Math.abs(got[i] - want[i]) + Math.abs(got[i + 1] - want[i + 1]) + Math.abs(got[i + 2] - want[i + 2])
        pd /= (got.length / 4) * 3
        step(`кадр превью после двух пресетов отличается от одного второго на ${pd.toFixed(2)} из 255`)
        if (pd > 3) throw new Error(`превью: пресеты накладываются (${pd.toFixed(1)})`)
        cp.useColorPage.setState({ open: false })
        step(`окно цветокоррекции: кнопок пресетов ${tiles.length}, грейдов у клипа ${grades.length}, после двух пресетов настройки второго: ${same}, перекрытий плиток ${overlap}; ${JSON.stringify(grades[0]?.params)}`)
        if (grades.length !== 1 || !same || overlap) throw new Error('пресеты цветокоррекции накладываются')
      }
      if (!lutErr.includes('LUT')) throw new Error('рендер с пропавшим LUT не остановился')
      useEditor.setState(saved)
      const worst = Math.max(...Object.values(results))
      step(`умный рендер: ${fastFps.toFixed(0)} кадр/с, ${(fast.bytes / 1048576).toFixed(1)} МБ, прямых кадров ${direct}/${fast.frames}, перерисовок слоя ${overlays}, неизменных кадров нарисовано ${stills}; файл: ${dm?.status}, ${dm?.duration?.toFixed(2)} с; отличие от сборки в окне (из 255): ${Object.entries(results).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')}`)
      // пустые промежутки (их и так нечего кодировать) идут обычным путём — допуск 15 %
      if (dm?.status !== 'ready' || direct < fast.frames * 0.85 || Math.abs((dm.duration ?? 0) - end) > 0.1 || worst > 4) throw new Error('умный рендер работает неверно')
    }
    {
      // звук длинного проекта сводится окнами по 30 с: громкость файла совпадает со сведением целиком
      const ex = await import('@/engine/export')
      const { placeMedia: pmA } = await import('@/store/editor')
      const { measureLoudness } = await import('@/lib/loudness')
      const saved = { doc: useEditor.getState().doc, project: useEditor.getState().project }
      useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 640, height: 360, fps: 30 } }))
      const [toneId2] = await importPaths([`${dir}/tone.wav`])
      for (let k = 0; k < 22; k++) pmA(toneId2, k * 3)
      const end = projectEnd()
      const whole = await ex.mixAudio(0, end, 48000, new AbortController().signal)
      const lw = measureLoudness([whole!.getChannelData(0), whole!.getChannelData(1)], 48000)
      const ta = performance.now()
      await ex.exportJurasCodec(
        { preset: 'jurascodec', quality: 'low', scale: 0.5, range: { start: 0, end }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
        `${dir}/selftest-longaudio.mp4`,
      )
      const { invoke } = await import('@tauri-apps/api/core')
      const raw = new Float32Array(await invoke<ArrayBuffer>('jc_audio', { path: `${dir}/selftest-longaudio.mp4`, from: 0, dur: 0, rate: 48000 }))
      const L = new Float32Array(raw.length / 2)
      const R = new Float32Array(raw.length / 2)
      for (let q = 0; q < L.length; q++) {
        L[q] = raw[2 * q]
        R[q] = raw[2 * q + 1]
      }
      const lf = measureLoudness([L, R], 48000)
      useEditor.setState(saved)
      step(`звук окнами: ${end.toFixed(0)} с, целиком ${lw.integrated.toFixed(2)} LUFS, в файле ${lf.integrated.toFixed(2)} LUFS, длина звука ${(L.length / 48000).toFixed(2)} с, ${Math.round(performance.now() - ta)} мс`)
      if (Math.abs(lw.integrated - lf.integrated) > 0.5 || Math.abs(L.length / 48000 - end) > 0.2) throw new Error('звук длинного проекта сведён неверно')
    }
    {
      // шина микшера и шумоподавление: шум + тон с 1 до 2 с; уровень шины, подавление шума, отсутствие сдвига во времени
      const ex = await import('@/engine/export')
      const { encodeWav } = await import('@/lib/exchange')
      const { placeMedia: pmN, commit: cm, updateTrack: utN } = await import('@/store/editor')
      const sr = 48000
      const buf = new AudioBuffer({ numberOfChannels: 2, length: sr * 4, sampleRate: sr })
      let seed = 7
      const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1
      for (let c = 0; c < 2; c++) {
        const d = buf.getChannelData(c)
        seed = 7
        for (let i = 0; i < d.length; i++) d[i] = 0.05 * rnd() + (i >= sr * 1.5 && i < sr * 2.5 ? 0.3 * Math.sin((2 * Math.PI * 440 * i) / sr) : 0)
      }
      await write(`${dir}/noisy.wav`, new Uint8Array(await encodeWav(buf).arrayBuffer()))
      const saved = { doc: useEditor.getState().doc, project: useEditor.getState().project }
      useEditor.setState((st) => ({ doc: { tracks: [], events: [], markers: [], regions: [] }, project: { ...st.project, width: 640, height: 360 } }))
      const [nid] = await importPaths([`${dir}/noisy.wav`])
      pmN(nid, 0)
      const tr = useEditor.getState().doc.tracks.find((t) => t.kind === 'audio')!
      const rms = (x: Float32Array, a: number, b: number) => {
        let q = 0
        for (let i = Math.floor(a); i < Math.floor(b); i++) q += x[i] * x[i]
        return Math.sqrt(q / (Math.floor(b) - Math.floor(a)))
      }
      const mixL = async () => (await ex.mixAudio(0, 4, sr, new AbortController().signal))!.getChannelData(0)
      const dry = await mixL()
      // шина с уровнем 0,5 (−6 дБ)
      cm('шина', (d) => ({ ...d, buses: [{ id: 'b1', name: 'Голос', level: 0.5, mute: false, color: '#3fae7a' }] }))
      utN(tr.id, { busId: 'b1' }, 'в шину')
      const viaBus = await mixL()
      const busDb = 20 * Math.log10(rms(viaBus, sr * 1.6, sr * 2.4) / rms(dry, sr * 1.6, sr * 2.4))
      // шумоподавление на шине
      cm('шумоподавление', (d) => ({ ...d, buses: d.buses!.map((b) => ({ ...b, level: 1, afx: [{ id: 'n', type: 'denoise', params: { reduction: 18, sensitivity: 0.5 } }] })) }))
      const den = await mixL()
      const noiseDb = 20 * Math.log10(rms(den, sr * 3.2, sr * 3.9) / rms(dry, sr * 3.2, sr * 3.9))
      const toneDb = 20 * Math.log10(rms(den, sr * 1.7, sr * 2.3) / rms(dry, sr * 1.7, sr * 2.3))
      // сдвиг во времени: начало тона (первый отсчёт заметно громче шума)
      const onset = (x: Float32Array) => {
        for (let i = sr; i < sr * 2; i++) if (Math.abs(x[i]) > 0.2) return i
        return -1
      }
      const shift = onset(den) - onset(dry)
      useEditor.setState(saved)
      step(`шина −6 дБ → ${busDb.toFixed(1)} дБ; шумоподавление: шум ${noiseDb.toFixed(1)} дБ, тон ${toneDb.toFixed(2)} дБ, сдвиг ${shift} отсч.`)
      if (Math.abs(busDb + 6.02) > 0.3 || noiseDb > -10 || Math.abs(toneDb) > 0.6 || Math.abs(shift) > 48) throw new Error('шина или шумоподавление работают неверно')
    }
    {
      // ProRes 422: MOV со звуком PCM, открывается обратно
      const ex2 = await import('@/engine/export')
      const { exportJurasCodec } = ex2
      const tp = performance.now()
      const pr = await exportJurasCodec(
        { preset: 'prores', quality: 'high', scale: 0.5, range: { start: 0, end: 2 }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
        `${dir}/selftest-prores.mov`,
      )
      const [pid] = await importPaths([`${dir}/selftest-prores.mov`])
      const pm = useEditor.getState().media.find((x) => x.id === pid)
      step(`ProRes этапы: план ${Math.round(ex2.renderTimes.plan)} мс, звук ${Math.round(ex2.renderTimes.audio)} мс, всё ${Math.round(ex2.renderTimes.total)} мс`)
      step(`ProRes: ${(pr.bytes / 1048576).toFixed(1)} МБ, ${pr.frames} кадров, ${Math.round(performance.now() - tp)} мс; открывается: ${pm?.status}, ${pm?.width}×${pm?.height}, звук ${pm?.hasAudio}`)
      if (pm?.status !== 'ready' || !pm.hasAudio) throw new Error('ProRes не открывается или без звука')
    }
    {
      // прокси: лёгкая копия 1080p-рендера, длительность как у исходника, превью переключается на неё
      const { makeProxy } = await import('@/lib/proxy')
      const jm = useEditor.getState().media.find((x) => x.path === `${dir}/selftest-jurascodec.mp4`)!
      const t3 = performance.now()
      makeProxy(jm.id)
      for (let i = 0; i < 300; i++) {
        const st = useEditor.getState().media.find((x) => x.id === jm.id)?.proxyState
        if (st === 'ready' || st === 'error') break
        await new Promise((r) => setTimeout(r, 100))
      }
      const pm = useEditor.getState().media.find((x) => x.id === jm.id)!
      if (pm.proxyState !== 'ready' || !pm.proxyUrl) throw new Error(`прокси не создан: ${pm.proxyState}`)
      const v = document.createElement('video')
      v.muted = true
      v.src = pm.proxyUrl
      await new Promise((r, j) => {
        v.onloadedmetadata = r
        v.onerror = () => j(new Error('прокси не открывается'))
      })
      step(`прокси: ${v.videoWidth}×${v.videoHeight}, ${v.duration.toFixed(2)} с (исходник ${jm.duration.toFixed(2)} с), ${Math.round(performance.now() - t3)} мс`)
      if (v.videoWidth > 960 || Math.abs(v.duration - jm.duration) > 0.1) throw new Error('прокси неверного размера или длительности')
    }
    // проект: импорт по пути, сохранение, открытие
    {
      const { saveProject, openProjectPath } = await import('@/lib/projectFile')
      newProject()
      const [mid] = await importPaths([`${dir}/selftest-h264.mp4`])
      const mm = useEditor.getState().media.find((x) => x.id === mid)
      step(`импорт по пути: ${mm?.status}, ${mm?.url?.slice(0, 24)}…, ${mm?.duration?.toFixed(2)} с`)
      placeMedia(mid, 0)
      useEditor.setState({ projectPath: `${dir}/test.jcproj` })
      step(`сохранение: ${await saveProject()}`)
      {
        const { invoke } = await import('@tauri-apps/api/core')
        const { markClean } = await import('@/lib/dirty')
        markClean()
        const st = useEditor.getState
        placeGenerator({ type: 'solid', color: '#000', color2: '#000', text: '' }, 'изм', 5)
        const dirtyAfterEdit = st().dirty
        await saveProject()
        const cleanAfterSave = !st().dirty
        placeGenerator({ type: 'solid', color: '#111', color2: '#000', text: '' }, 'изм2', 6)
        await saveProject()
        placeGenerator({ type: 'solid', color: '#222', color2: '#000', text: '' }, 'изм3', 7)
        await saveProject()
        const b = await invoke<(number | null)[]>('stat_paths', {
          paths: [1, 2, 3].map((n) => `${dir}/test.backup${n}.jcproj`),
        })
        step(`изменения: после правки dirty=${dirtyAfterEdit}, после сохранения чисто=${cleanAfterSave}; копии: ${b.map((x) => (x === null ? '—' : 'есть')).join(', ')}`)
      }
      newProject()
      await openProjectPath(`${dir}/test.jcproj`, { confirmed: true })
      for (let i = 0; i < 100 && !mediaById(mid)?.peaks; i++) await new Promise((r) => setTimeout(r, 50))
      const after = useEditor.getState()
      if (!mediaById(mid)?.peaks?.length || mediaById(mid)?.peaksRate !== 200 || after.dirty) throw new Error('при открытии проекта потеряна волна или изменился документ')
      step(`открытие: событий ${after.doc.events.length}, медиа ${after.media.map((x) => x.status).join(',')}, пропавших ${after.missingMedia.length}`)
      // тест не должен оставлять следов в недавних проектах и автосохранении
      const { removeRecent } = await import("@/lib/projectFile")
      const { removeAppFile } = await import("@/lib/settings")
      removeRecent(`${dir}/test.jcproj`)
      await removeAppFile("autosave.jcproj")
    }
    report.ok = true
  } catch (e) {
    report.ok = false
    report.error = `${(e as Error).name}: ${(e as Error).message}\n${(e as Error).stack ?? ''}`
  }
  await write(`${dir}/selftest.json`, new TextEncoder().encode(JSON.stringify(report, null, 2)))
}

/** Самопроверка обновления: проверить манифест, скачать и установить (без перезапуска). */
export async function runUpdateTest(dir: string) {
  const { appVersion, checkForUpdate, installUpdate, getUpdateUrl } = await import('@/lib/updates')
  const report: Record<string, unknown> = { url: getUpdateUrl(), before: await appVersion() }
  try {
    const info = await checkForUpdate()
    report.found = info
    if (info) {
      let last = 0
      await installUpdate(info.version, getUpdateUrl(), (_, bytes) => (last = bytes))
      report.downloadedBytes = last
      report.installed = true
    }
    report.ok = true
  } catch (e) {
    report.ok = false
    report.error = String(e)
  }
  await write(`${dir}/updatetest.json`, new TextEncoder().encode(JSON.stringify(report, null, 2)))
}

/** Самопроверка импорта: каждый файл из папки — статус, тип, размещение на таймлайне. */
export async function runMediaTest(dir: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  const files = ['photo.png', 'photo.jpg', 'photo.heic', 'tone.wav', 'tone.m4a', 'tone.aiff'].map((f) => `${dir}/${f}`)
  const out: Record<string, unknown> = {}
  for (const f of files) {
    newProject()
    useEditor.setState({ media: [] })
    const [id] = await importPaths([f])
    const m = useEditor.getState().media.find((x) => x.id === id)
    const video = useEditor.getState().doc.tracks.find((t) => t.kind === 'video')!
    if (m?.status === 'ready') placeMedia(id, 0, video.id)
    const s = useEditor.getState()
    out[f.split('/').pop()!] = {
      status: m?.status,
      error: m?.error,
      kind: m?.kind,
      v: m?.hasVideo,
      a: m?.hasAudio,
      dur: m?.duration,
      size: `${m?.width}x${m?.height}`,
      thumbs: m?.thumbs.length,
      events: s.doc.events.map((e) => `${e.kind}→${s.doc.tracks.find((t) => t.id === e.trackId)?.kind}`),
    }
  }
  // фото в кадре превью: средняя яркость центра кадра
  {
    newProject()
    useEditor.setState({ media: [] })
    const [pid] = await importPaths([`${dir}/photo.png`])
    placeMedia(pid, 0)
    const { player } = await import('@/engine/player')
    player.render(document.createElement('canvas'), { time: 0.5, size: { w: 160, h: 90 } })
    await new Promise((r) => setTimeout(r, 500)) // картинка загружается в память асинхронно
    const c = document.createElement('canvas')
    player.render(c, { time: 0.5, size: { w: 160, h: 90 } })
    const d = c.getContext('2d')!.getImageData(40, 20, 80, 50).data
    let sum = 0
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2]
    out.photoInPreview = { brightness: +(sum / (d.length / 4) / 3).toFixed(1) }
  }
  // новые дорожки при размещении выше/ниже
  {
    newProject()
    useEditor.setState({ media: [] })
    const [vid] = await importPaths([`${dir}/photo.jpg`])
    const [aid] = await importPaths([`${dir}/tone.wav`])
    placeMedia(vid, 0, 'new:top')
    placeMedia(aid, 0, 'new:bottom')
    placeMedia(vid, 3, 'new:bottom')
    const s = useEditor.getState()
    out.newTracks = s.doc.tracks.map((t) => `${t.kind}:${s.doc.events.filter((e) => e.trackId === t.id).length}`).join(' | ')
  }
  await invoke('save_file', new TextEncoder().encode(JSON.stringify(out, null, 2)), {
    headers: { 'x-path': encodeURIComponent(`${dir}/mediatest.json`) },
  })
}
