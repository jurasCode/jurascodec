//! jurasCodec: передача кадров и звука из интерфейса в нативный кодировщик `jcenc`
//! (Swift + VideoToolbox + AVAssetWriter), который поставляется вместе с программой.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;

/// Процесс кодировщика + очередь переупорядочивания: сообщения приходят параллельно,
/// а в кодировщик пишутся строго по порядковому номеру `x-seq`.
#[derive(Default)]
pub struct Encoder(Mutex<Option<Proc>>);

pub struct Proc {
    child: Child,
    stdin: ChildStdin,
    next_seq: u64,
    waiting: BTreeMap<u64, Vec<u8>>,
}

#[derive(serde::Deserialize)]
pub struct EncodeArgs {
    out: String,
    width: u32,
    height: u32,
    fps_num: u32,
    fps_den: u32,
    codec: String,
    #[serde(default = "default_rate_mode")]
    rate_mode: String,
    quality: f32,
    bitrate: u64,
    max_bitrate: u64,
    channels: u32,
    audio_rate: u32,
}

fn default_rate_mode() -> String {
    "quality".into()
}

fn jcenc_path() -> Result<std::path::PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let p = exe.parent().ok_or("нет папки программы")?.join("jcenc");
    if p.is_file() {
        Ok(p)
    } else {
        Err(format!("кодировщик jurasCodec не найден: {}", p.display()))
    }
}

#[tauri::command]
pub fn jc_enc_start(state: tauri::State<'_, Encoder>, args: EncodeArgs) -> Result<String, String> {
    let mut slot = state.0.lock().unwrap();
    if let Some(mut p) = slot.take() {
        let _ = p.child.kill();
    }
    let mut child = Command::new(jcenc_path()?)
        .args([
            "--out", &args.out,
            "--width", &args.width.to_string(),
            "--height", &args.height.to_string(),
            "--fps-num", &args.fps_num.to_string(),
            "--fps-den", &args.fps_den.to_string(),
            "--codec", &args.codec,
            "--rate-mode", &args.rate_mode,
            "--quality", &args.quality.to_string(),
            "--bitrate", &args.bitrate.to_string(),
            "--max-bitrate", &args.max_bitrate.to_string(),
            "--channels", &args.channels.to_string(),
            "--audio-rate", &args.audio_rate.to_string(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("не удалось запустить кодировщик: {e}"))?;
    // первая строка — «ready <режим>»
    let mut out = child.stdout.take().ok_or("нет вывода кодировщика")?;
    let mut line = Vec::new();
    let mut b = [0u8; 1];
    while out.read(&mut b).map_err(|e| e.to_string())? == 1 && b[0] != b'\n' {
        line.push(b[0]);
    }
    child.stdout = Some(out);
    let ready = String::from_utf8_lossy(&line).to_string();
    if !ready.starts_with("ready") {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        let _ = child.wait();
        return Err(if err.is_empty() { "кодировщик не запустился".into() } else { err.trim().to_string() });
    }
    let stdin = child.stdin.take().ok_or("нет входа кодировщика")?;
    *slot = Some(Proc { child, stdin, next_seq: 0, waiting: BTreeMap::new() });
    Ok(ready.trim_start_matches("ready").trim().to_string())
}

/// Кадр (тип 1) или звук (тип 2): тело — сырые байты, тип/флаги/индекс/порядковый номер — в заголовках.
/// Асинхронная команда: несколько кадров передаются одновременно (в 2,5 раза быстрее последовательной передачи).
#[tauri::command]
pub async fn jc_enc_write(state: tauri::State<'_, Encoder>, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("ожидались двоичные данные".into());
    };
    let h = |k: &str| -> u32 {
        request.headers().get(k).and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok()).unwrap_or(0)
    };
    let mut msg = Vec::with_capacity(10 + data.len());
    msg.push(h("x-type") as u8);
    msg.push(h("x-flags") as u8);
    msg.extend_from_slice(&h("x-index").to_le_bytes());
    msg.extend_from_slice(&(data.len() as u32).to_le_bytes());
    msg.extend_from_slice(data);
    let seq = h("x-seq") as u64;
    let mut slot = state.0.lock().unwrap();
    let p = slot.as_mut().ok_or("кодировщик не запущен")?;
    p.waiting.insert(seq, msg);
    // записать всё, что идёт подряд от ожидаемого номера
    while let Some(m) = p.waiting.remove(&p.next_seq) {
        p.stdin.write_all(&m).map_err(|e| format!("кодировщик остановился: {e}"))?;
        p.next_seq += 1;
    }
    Ok(())
}

/// Завершить файл. Возвращает «<байт> <кадров> <режим>».
#[tauri::command]
pub fn jc_enc_finish(state: tauri::State<'_, Encoder>) -> Result<String, String> {
    let Proc { mut child, mut stdin, waiting, .. } = state.0.lock().unwrap().take().ok_or("кодировщик не запущен")?;
    if !waiting.is_empty() {
        let _ = child.kill();
        return Err("часть кадров не дошла до кодировщика".into());
    }
    let _ = stdin.write_all(&[3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    drop(stdin);
    let mut out = String::new();
    if let Some(mut o) = child.stdout.take() {
        let _ = o.read_to_string(&mut out);
    }
    let mut err = String::new();
    if let Some(mut e) = child.stderr.take() {
        let _ = e.read_to_string(&mut err);
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() {
        return Err(if err.is_empty() { "кодировщик завершился с ошибкой".into() } else { err.trim().to_string() });
    }
    out.lines()
        .find_map(|l| l.strip_prefix("done ").map(str::to_string))
        .ok_or_else(|| "кодировщик не сообщил о завершении".into())
}

#[tauri::command]
pub fn jc_enc_cancel(state: tauri::State<'_, Encoder>) {
    if let Some(mut p) = state.0.lock().unwrap().take() {
        let _ = p.child.kill();
        let _ = p.child.wait();
    }
}
