// Самопроверка рендера внутри настольной версии (WebKit).
// Запуск: окно с адресом …#selftest=/папка/для/отчёта — собирает тестовый проект,
// рендерит его в H.264 и HEVC, переимпортирует результат и пишет selftest.json.

import { canEncodeAudio, canEncodeVideo } from 'mediabunny'
import { exportProject } from '@/engine/export'
import { importPaths } from '@/engine/media'
import { addFx, newProject, placeGenerator, placeMedia, projectEnd, useEditor } from '@/store/editor'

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
    const a = await exportProject({
      preset: 'h264', quality: 'medium', scale: 0.5, range: { start: 0, end: 3 }, audio: true,
      signal: new AbortController().signal, onProgress: () => {},
    })
    await write(`${dir}/selftest-h264.mp4`, new Uint8Array(await a.arrayBuffer()))
    step(`h264: ${a.size} байт за ${Math.round(performance.now() - t0)} мс`)

    // переимпорт — проверка декода видео в WebKit и рендера с реальным видеоисточником
    newProject()
    const [vid] = await importPaths([`${dir}/selftest-h264.mp4`])
    const m = useEditor.getState().media.find((x) => x.id === vid)
    step(`переимпорт: ${m?.status}, ${m?.width}×${m?.height}, ${m?.duration?.toFixed(2)} с, звук ${m?.hasAudio}`)
    placeMedia(vid, 0)
    const t1 = performance.now()
    const b = await exportProject({
      preset: 'hevc', quality: 'medium', scale: 0.5, range: { start: 0, end: projectEnd() }, audio: true,
      signal: new AbortController().signal, onProgress: () => {},
    })
    await write(`${dir}/selftest-hevc.mp4`, new Uint8Array(await b.arrayBuffer()))
    step(`hevc из видеоисточника: ${b.size} байт за ${Math.round(performance.now() - t1)} мс`)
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
      // ProRes 422: MOV со звуком PCM, открывается обратно
      const { exportJurasCodec } = await import('@/engine/export')
      const tp = performance.now()
      const pr = await exportJurasCodec(
        { preset: 'prores', quality: 'high', scale: 0.5, range: { start: 0, end: 2 }, audio: true, signal: new AbortController().signal, onProgress: () => {} },
        `${dir}/selftest-prores.mov`,
      )
      const [pid] = await importPaths([`${dir}/selftest-prores.mov`])
      const pm = useEditor.getState().media.find((x) => x.id === pid)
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
      const after = useEditor.getState()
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
      await installUpdate((_, bytes) => (last = bytes))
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
