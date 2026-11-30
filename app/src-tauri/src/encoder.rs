//! jurasCodec: передача кадров и звука из интерфейса в нативный кодировщик `jcenc`
//! (Swift + VideoToolbox + AVAssetWriter), который поставляется вместе с программой.

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};

/// Процесс кодировщика + очередь переупорядочивания: сообщения приходят параллельно,
/// а в кодировщик пишутся строго по порядковому номеру `x-seq`.
#[derive(Default)]
pub struct Encoder(Arc<Mutex<Option<Proc>>>);

impl Clone for Encoder {
    fn clone(&self) -> Self {
        Encoder(self.0.clone())
    }
}

pub struct Proc {
    child: Child,
    stdin: Option<ChildStdin>,
    next_seq: u64,
    waiting: BTreeMap<u64, Vec<u8>>,
    /// путь к выходному файлу — удаляется при отмене и ошибке
    out: std::path::PathBuf,
    /// stderr кодировщика читается в фоне, чтобы канал не переполнился и процесс не завис
    stderr: Arc<Mutex<String>>,
}

impl Proc {
    fn err_text(&self) -> String {
        self.stderr.lock().map(|e| e.trim().to_string()).unwrap_or_default()
    }
    /// Остановить кодировщик и удалить недописанный файл.
    fn abort(mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_file(&self.out);
    }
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
    if let Some(p) = slot.take() {
        p.abort();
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
    let stderr = Arc::new(Mutex::new(String::new()));
    if let Some(mut e) = child.stderr.take() {
        let buf = stderr.clone();
        std::thread::spawn(move || {
            let mut chunk = [0u8; 4096];
            while let Ok(n) = e.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                if let Ok(mut b) = buf.lock() {
                    if b.len() < 64 * 1024 {
                        b.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    }
                }
            }
        });
    }
    *slot = Some(Proc { child, stdin: Some(stdin), next_seq: 0, waiting: BTreeMap::new(), out: args.out.clone().into(), stderr });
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
    // запись в канал блокирующая: выполняется вне потоков асинхронного рантайма, чтобы не тормозить остальные команды
    let enc = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut slot = enc.0.lock().unwrap();
        let p = slot.as_mut().ok_or("кодировщик не запущен")?;
        p.waiting.insert(seq, msg);
        // записать всё, что идёт подряд от ожидаемого номера
        while let Some(m) = p.waiting.remove(&p.next_seq) {
            let res = match p.stdin.as_mut() {
                Some(w) => w.write_all(&m),
                None => Err(std::io::Error::other("вход закрыт")),
            };
            if let Err(e) = res {
                let err = p.err_text();
                return Err(if err.is_empty() { format!("кодировщик остановился: {e}") } else { err });
            }
            p.next_seq += 1;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Завершить файл. Возвращает «<байт> <кадров> <режим>».
#[tauri::command]
pub fn jc_enc_finish(state: tauri::State<'_, Encoder>) -> Result<String, String> {
    let mut p = state.0.lock().unwrap().take().ok_or("кодировщик не запущен")?;
    if !p.waiting.is_empty() {
        p.abort();
        return Err("часть кадров не дошла до кодировщика".into());
    }
    // сообщение «конец» и закрытие входа, затем ждём итоговую строку
    if let Some(mut w) = p.stdin.take() {
        let _ = w.write_all(&[3, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    }
    let mut out = String::new();
    if let Some(mut o) = p.child.stdout.take() {
        let _ = o.read_to_string(&mut out);
    }
    let status = p.child.wait().map_err(|e| e.to_string())?;
    if !status.success() {
        let err = p.err_text();
        let _ = std::fs::remove_file(&p.out);
        return Err(if err.is_empty() { "кодировщик завершился с ошибкой".into() } else { err });
    }
    out.lines()
        .find_map(|l| l.strip_prefix("done ").map(str::to_string))
        .ok_or_else(|| "кодировщик не сообщил о завершении".into())
}

#[tauri::command]
pub fn jc_enc_cancel(state: tauri::State<'_, Encoder>) {
    if let Some(p) = state.0.lock().unwrap().take() {
        p.abort();
    }
}

// ---------------------------------------------------------------- прокси

/// Стабильный хэш (FNV-1a): имя прокси не меняется между версиями программы.
fn fnv(s: &str) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// Путь прокси для исходника: папка программы/proxies, имя — от пути, размера и времени изменения
/// (изменённый файл получит новый прокси).
fn proxy_file(app: &tauri::AppHandle, src: &str) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let meta = std::fs::metadata(src).map_err(|e| format!("исходник недоступен: {e}"))?;
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if cfg!(debug_assertions) {
        dir = dir.join("dev");
    }
    let dir = dir.join("proxies");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{:016x}.mp4", fnv(&format!("{src}|{}|{mtime}", meta.len())))))
}

/// Готовый прокси (если уже создан), иначе null.
#[tauri::command]
pub fn proxy_existing(app: tauri::AppHandle, src: String) -> Option<String> {
    proxy_file(&app, &src).ok().filter(|p| p.is_file()).map(|p| p.to_string_lossy().to_string())
}

#[derive(Clone, serde::Serialize)]
struct ProxyProgress {
    src: String,
    p: f32,
}

/// Создать прокси (960×540 H.264) в фоне; прогресс — событие `proxy-progress`. Возвращает путь прокси.
#[tauri::command]
pub async fn make_proxy(app: tauri::AppHandle, src: String) -> Result<String, String> {
    use tauri::Emitter;
    let out = proxy_file(&app, &src)?;
    if out.is_file() {
        return Ok(out.to_string_lossy().to_string());
    }
    let exe = jcenc_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::BufRead;
        let mut child = Command::new(exe)
            .args(["--proxy-in", &src, "--out", &out.to_string_lossy()])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("не удалось запустить: {e}"))?;
        let stdout = child.stdout.take().ok_or("нет вывода")?;
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(p) = line.strip_prefix("progress ").and_then(|v| v.trim().parse::<f32>().ok()) {
                let _ = app.emit("proxy-progress", ProxyProgress { src: src.clone(), p });
            }
        }
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        if !status.success() || !out.is_file() {
            return Err(if err.trim().is_empty() { "прокси не создан".to_string() } else { err.trim().to_string() });
        }
        Ok(out.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Удалить все файлы прокси. Возвращает освобождённый объём, байт.
#[tauri::command]
pub fn clear_proxy_cache(app: tauri::AppHandle) -> Result<u64, String> {
    use tauri::Manager;
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if cfg!(debug_assertions) {
        dir = dir.join("dev");
    }
    let dir = dir.join("proxies");
    let mut freed = 0;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for f in rd.flatten() {
            let p = f.path();
            if p.extension().is_some_and(|e| e == "mp4") {
                freed += f.metadata().map(|m| m.len()).unwrap_or(0);
                let _ = std::fs::remove_file(p);
            }
        }
    }
    Ok(freed)
}

/// Проверка исходника для прямого пути jurasCodec: размер кадра в файле, пригодность (не HDR)
/// и поворот кадра (матрица a b c d tx ty — видео с телефона).
#[tauri::command]
pub async fn jc_probe(path: String) -> Result<(u32, u32, bool, Vec<f64>), String> {
    let exe = jcenc_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = Command::new(exe).args(["--probe-in", &path]).output().map_err(|e| e.to_string())?;
        let s = String::from_utf8_lossy(&out.stdout);
        let v: Vec<&str> = s.split_whitespace().collect();
        if v.len() == 10 && v[0] == "probe" {
            let tr = v[4..10].iter().map(|x| x.parse().unwrap_or(0.0)).collect();
            Ok((v[1].parse().unwrap_or(0), v[2].parse().unwrap_or(0), v[3] == "1", tr))
        } else {
            Err("исходник не читается".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
