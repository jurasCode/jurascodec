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
    /// Изолированная папка принадлежит родителю и удалится даже при SIGKILL кодировщика.
    draft: RenderDraft,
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
        // RenderDraft удаляет только файлы этого задания.
    }
}

struct RenderDraft {
    dir: tempfile::TempDir,
    target: std::path::PathBuf,
}

impl RenderDraft {
    fn new(path: &str) -> Result<Self, String> {
        let target = std::path::PathBuf::from(path);
        let parent = target.parent().ok_or("неверный путь рендера")?;
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let dir = tempfile::Builder::new().prefix(".jc-encode-").tempdir_in(parent)
            .map_err(|e| format!("не удалось создать временную папку рендера: {e}"))?;
        Ok(Self { dir, target })
    }

    fn path(&self) -> std::path::PathBuf {
        self.dir.path().join(if self.target.extension().is_some_and(|s| s == "mov") { "video.mov" } else { "video.mp4" })
    }

    fn publish(self) -> Result<(), String> {
        let path = self.path();
        if !nonempty_file(&path) {
            return Err("нет готового файла рендера".into());
        }
        std::fs::rename(path, &self.target).map_err(|e| format!("не удалось переместить результат рендера: {e}"))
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
    #[serde(default)]
    gop: Option<f64>,
    /// HDR-вывод: "hlg" или "pq" (HEVC Main10, BT.2020)
    #[serde(default)]
    hdr: Option<String>,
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
    crate::check_write_path(&args.out)?;
    let mut slot = state.0.lock().unwrap();
    if slot.is_some() {
        return Err("уже идёт другой рендер".into());
    }
    let draft = RenderDraft::new(&args.out)?;
    let mut child = Command::new(jcenc_path()?)
        .args([
            "--out", &draft.path().to_string_lossy(),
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
            "--gop", &args.gop.unwrap_or(2.0).to_string(),
        ])
        .args(args.hdr.iter().flat_map(|h| ["--hdr".to_string(), h.clone()]))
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
    *slot = Some(Proc { child, stdin: Some(stdin), next_seq: 0, waiting: BTreeMap::new(), draft, stderr });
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
        return Err(if err.is_empty() { "кодировщик завершился с ошибкой".into() } else { err });
    }
    let result = out.lines()
        .find_map(|l| l.strip_prefix("done ").map(str::to_string))
        .ok_or("кодировщик не сообщил о завершении")?;
    p.draft.publish()?;
    Ok(result)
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
    let p = proxy_file(&app, &src).ok().filter(|p| nonempty_file(p))?;
    // отметка использования: давно не нужные прокси удаляются автоматически (clean_proxy_cache)
    if let Ok(f) = std::fs::File::options().append(true).open(&p) {
        let _ = f.set_modified(std::time::SystemTime::now());
    }
    Some(p.to_string_lossy().to_string())
}

fn nonempty_file(path: &std::path::Path) -> bool {
    path.metadata().is_ok_and(|meta| meta.is_file() && meta.len() > 0)
}

// Прерванное кодирование не должно выглядеть как готовое видео при следующем запуске.
struct ProxyDraft(std::path::PathBuf);

impl ProxyDraft {
    fn new(out: &std::path::Path) -> Self {
        static ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let id = ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        Self(out.with_file_name(format!(".jc-proxy-{}-{id}.mp4", std::process::id())))
    }

    fn finish(self, out: &std::path::Path) -> Result<(), String> {
        if !nonempty_file(&self.0) {
            return Err("кодировщик не создал прокси".into());
        }
        std::fs::rename(&self.0, out).map_err(|e| format!("не удалось сохранить прокси: {e}"))
    }
}

impl Drop for ProxyDraft {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// Автоочистка кэша прокси при запуске: удаляются прокси, не нужные 30 дней, и самые старые сверх 20 ГБ.
pub fn clean_proxy_cache(app: &tauri::AppHandle) {
    use tauri::Manager;
    let Ok(mut dir) = app.path().app_data_dir() else { return };
    if cfg!(debug_assertions) {
        dir = dir.join("dev");
    }
    let Ok(rd) = std::fs::read_dir(dir.join("proxies")) else { return };
    let now = std::time::SystemTime::now();
    let mut files: Vec<(std::path::PathBuf, u64, std::time::SystemTime)> = rd
        .flatten()
        .filter_map(|f| {
            let m = f.metadata().ok()?;
            Some((f.path(), m.len(), m.modified().ok()?))
        })
        .collect();
    files.retain(|(p, _, t)| {
        let old = now.duration_since(*t).map(|d| d.as_secs() > 30 * 86400).unwrap_or(false);
        if old {
            let _ = std::fs::remove_file(p);
        }
        !old
    });
    files.sort_by_key(|(_, _, t)| std::cmp::Reverse(*t));
    let mut total = 0u64;
    for (p, len, _) in files {
        total += len;
        if total > 20 * 1024 * 1024 * 1024 {
            let _ = std::fs::remove_file(p);
        }
    }
}

/// Объём оперативной памяти Mac, байт (для лимита кэша превью).
#[tauri::command]
pub fn system_memory() -> u64 {
    Command::new("/usr/sbin/sysctl").args(["-n", "hw.memsize"]).output().ok()
        .and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse().ok())
        .unwrap_or(8 * 1024 * 1024 * 1024)
}

#[derive(Clone, serde::Serialize)]
struct ProxyProgress {
    src: String,
    p: f32,
}

/// Создать прокси (960×540 H.264) в фоне; прогресс — событие `proxy-progress`. Возвращает путь прокси.
#[tauri::command]
pub async fn make_proxy(app: tauri::AppHandle, src: String) -> Result<String, String> {
    let out = proxy_file(&app, &src)?;
    if nonempty_file(&out) {
        return Ok(out.to_string_lossy().to_string());
    }
    let exe = jcenc_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::BufRead;
        use tauri::Emitter;
        let draft = ProxyDraft::new(&out);
        let mut child = Command::new(exe)
            .args(["--proxy-in", &src, "--out", &draft.0.to_string_lossy()])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("не удалось запустить: {e}"))?;
        let stdout = child.stdout.take().ok_or("нет вывода")?;
        let mut stderr = child.stderr.take().ok_or("нет канала ошибок")?;
        let errors = std::thread::spawn(move || {
            let mut err = String::new();
            let _ = stderr.read_to_string(&mut err);
            err
        });
        for line in std::io::BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(p) = line.strip_prefix("progress ").and_then(|v| v.trim().parse::<f32>().ok()) {
                let _ = app.emit("proxy-progress", ProxyProgress { src: src.clone(), p });
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        let err = errors.join().unwrap_or_default();
        if !status.success() {
            return Err(if err.trim().is_empty() { "прокси не создан".to_string() } else { err.trim().to_string() });
        }
        draft.finish(&out)?;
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
                let bytes = f.metadata().map(|m| m.len()).unwrap_or(0);
                std::fs::remove_file(p).map_err(|e| format!("не удалось удалить прокси: {e}"))?;
                freed += bytes;
            }
        }
    }
    Ok(freed)
}

/// Проверка исходника для прямого пути jurasCodec: размер кадра в файле, пригодность (не HDR)
/// и поворот кадра (матрица a b c d tx ty — видео с телефона).
#[tauri::command]
pub async fn jc_probe(path: String) -> Result<(u32, u32, bool, Vec<f64>, bool), String> {
    let exe = jcenc_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = Command::new(exe).args(["--probe-in", &path]).output().map_err(|e| e.to_string())?;
        let s = String::from_utf8_lossy(&out.stdout);
        let v: Vec<&str> = s.split_whitespace().collect();
        if v.len() == 11 && v[0] == "probe" {
            let tr = v[4..10].iter().map(|x| x.parse().unwrap_or(0.0)).collect();
            Ok((v[1].parse().unwrap_or(0), v[2].parse().unwrap_or(0), v[3] == "1", tr, v[10] == "1"))
        } else {
            Err("исходник не читается".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Запустить кодировщик со вспомогательным режимом и вернуть его stdout (сырые байты).
fn jcenc_bytes(args: Vec<String>) -> Result<Vec<u8>, String> {
    let out = Command::new(jcenc_path()?).args(&args).output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(out.stdout)
}

/// Звук файла по частям: PCM float32 стерео с чередованием, частота rate (без загрузки файла в память).
#[tauri::command]
pub async fn jc_audio(path: String, from: f64, dur: f64, rate: u32) -> Result<tauri::ipc::Response, String> {
    let args = vec!["--audio-in".into(), path, "--from".into(), from.to_string(), "--dur".into(), dur.to_string(), "--rate".into(), rate.to_string()];
    let bytes = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[derive(serde::Deserialize, serde::Serialize)]
pub struct AudioSlice {
    path: String,
    from: f64,
    dur: f64,
    rate: u32,
}

/// Пакетное декодирование кусков звука в одном процессе jcenc (кэширует открытые файлы при сотнях нарезок).
#[tauri::command]
pub async fn jc_audio_batch(items: Vec<AudioSlice>) -> Result<tauri::ipc::Response, String> {
    let json = serde_json::to_vec(&items).map_err(|e| e.to_string())?;
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let mut child = Command::new(jcenc_path()?)
            .arg("--audio-batch")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(&json).map_err(|e| e.to_string())?;
        }
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(out.stdout)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Волна звука: пиковые уровни float32, rate точек в секунду (для файлов любого размера).
#[tauri::command]
pub async fn jc_peaks(path: String, rate: u32) -> Result<tauri::ipc::Response, String> {
    let args = vec!["--peaks-in".into(), path, "--rate".into(), rate.to_string()];
    let bytes = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Точный пик звука куска файла (0..1+) — для нормализации событий.
#[tauri::command]
pub async fn jc_peak(path: String, from: f64, dur: f64) -> Result<f64, String> {
    let args = vec!["--peak-in".into(), path, "--from".into(), from.to_string(), "--dur".into(), dur.to_string()];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    String::from_utf8_lossy(&out)
        .trim()
        .strip_prefix("peak ")
        .and_then(|v| v.parse().ok())
        .ok_or_else(|| "пик не измерен".into())
}

fn render_temp(path: &str) -> Result<&std::path::Path, String> {
    crate::check_write_path(path)?;
    let p = std::path::Path::new(path);
    if !p.file_name().and_then(|n| n.to_str()).is_some_and(|s| s.starts_with(".jc-render-")) {
        return Err("неверное имя временного файла".into());
    }
    Ok(p)
}

// Не допускаем замены даже при создании чужого файла во время рендера.
#[cfg(target_os = "macos")]
fn move_new(source: &std::path::Path, dest: &std::path::Path) -> std::io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let from = CString::new(source.as_os_str().as_bytes())?;
    let to = CString::new(dest.as_os_str().as_bytes())?;
    // SAFETY: обе строки с завершающим нулём живут до возврата системного вызова.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn move_new(source: &std::path::Path, dest: &std::path::Path) -> std::io::Result<()> {
    std::fs::hard_link(source, dest)?;
    std::fs::remove_file(source)
}

/// Подменять файл назначения только готовым результатом из той же папки.
#[tauri::command]
pub fn commit_render_file(temp: String, path: String, exclusive: bool) -> Result<(), String> {
    let source = render_temp(&temp)?;
    crate::check_write_path(&path)?;
    let dest = std::path::Path::new(&path);
    if source.parent() != dest.parent() || !source.is_file() || source.metadata().map_or(true, |m| m.len() == 0) {
        return Err("нет готового файла рендера".into());
    }
    let result = if exclusive { move_new(source, dest) } else { std::fs::rename(source, dest) };
    result.map_err(|e| format!("не удалось сохранить результат «{path}»: {e}"))
}

/// Удалить недописанный файл рендера (отмена или ошибка).
#[tauri::command]
pub fn remove_render_file(path: String) {
    if let Ok(temp) = render_temp(&path) {
        let _ = std::fs::remove_file(temp);
    }
}

/// Пакет точных миниатюр для видимого участка таймлайна.
#[tauri::command]
pub async fn jc_thumbs(path: String, times: Vec<f64>) -> Result<serde_json::Value, String> {
    if times.is_empty() || times.len() > 48 || !times.iter().all(|t| t.is_finite() && *t >= 0.0 && *t < 1e9) {
        return Err("некорректный диапазон миниатюр".into());
    }
    let list = times.iter().map(|t| t.to_string()).collect::<Vec<_>>().join(",");
    let args = vec!["--thumbs-in".into(), path, "--times".into(), list];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    serde_json::from_slice(&out).map_err(|e| format!("ошибка миниатюр: {e}"))
}

/// Поиск склеек в заданном интервале исходника.
#[tauri::command]
pub async fn jc_scenes(path: String, from: f64, dur: f64, threshold: f64) -> Result<Vec<f64>, String> {
    let args = vec!["--scenes-in".into(), path, "--from".into(), from.to_string(), "--dur".into(), dur.to_string(), "--threshold".into(), threshold.to_string()];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    serde_json::from_slice(&out).map_err(|e| format!("ошибка анализа сцен: {e}"))
}

/// Анализ дрожания камеры: смещение каждого кадра куска относительно первого (JSON).
#[tauri::command]
pub async fn jc_stabilize(path: String, from: f64, dur: f64) -> Result<String, String> {
    let args = vec!["--stab-in".into(), path, "--from".into(), from.to_string(), "--dur".into(), dur.to_string()];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    Ok(String::from_utf8_lossy(&out).to_string())
}

/// Распознавание речи куска файла на этом Mac (субтитры): JSON со словами и их временем.
#[tauri::command]
pub async fn jc_transcribe(path: String, from: f64, dur: f64, locale: String) -> Result<String, String> {
    let args = vec!["--transcribe".into(), path, "--from".into(), from.to_string(), "--dur".into(), dur.to_string(), "--locale".into(), locale];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    Ok(String::from_utf8_lossy(&out).to_string())
}

/// Запись голоса с микрофона: процесс jcenc, пока он жив — идёт запись; уровни — событием «rec-level».
#[derive(Default)]
pub struct Recorder(Mutex<Option<(std::process::Child, std::sync::mpsc::Receiver<f64>)>>);

#[tauri::command]
pub fn jc_record_start(app: tauri::AppHandle, state: tauri::State<'_, Recorder>, name: String) -> Result<String, String> {
    use std::io::BufRead;
    use tauri::Emitter;
    let mut slot = state.0.lock().unwrap();
    if slot.is_some() {
        return Err("запись уже идёт".into());
    }
    if name.is_empty() || name.contains('/') || name.contains("..") {
        return Err("недопустимое имя файла записи".into());
    }
    // записи — в «Фильмы/JurasCodec/Голос»
    let dir = std::path::PathBuf::from(std::env::var("HOME").map_err(|e| e.to_string())?).join("Movies/JurasCodec/Голос");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dest = dir.join(name);
    if dest.exists() {
        return Err("файл записи уже существует".into());
    }
    let path = dest.to_string_lossy().to_string();
    let mut child = Command::new(jcenc_path()?)
        .args(["--record", &path])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("не удалось запустить запись: {e}"))?;
    let out = std::io::BufReader::new(child.stdout.take().ok_or("нет вывода")?);
    let mut lines = out.lines();
    // первая строка — «start <частота>» или ошибка (нет доступа к микрофону)
    let first = lines.next().and_then(|l| l.ok()).unwrap_or_default();
    if first.strip_prefix("start ").is_none() {
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        let _ = child.wait();
        return Err(err.trim().trim_start_matches("jcenc: ").to_string());
    };
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        for l in lines.map_while(Result::ok) {
            if let Some(v) = l.strip_prefix("lvl ") {
                let _ = app.emit("rec-level", v.trim().parse::<f64>().unwrap_or(0.0));
            } else if let Some(d) = l.strip_prefix("done ") {
                let _ = tx.send(d.trim().parse::<f64>().unwrap_or(0.0));
            }
        }
    });
    *slot = Some((child, rx));
    Ok(path)
}

/// Остановить запись: длительность записанного в секундах.
#[tauri::command]
pub async fn jc_record_stop(state: tauri::State<'_, Recorder>) -> Result<f64, String> {
    let Some((mut child, rx)) = state.0.lock().unwrap().take() else { return Err("запись не идёт".into()) };
    drop(child.stdin.take()); // закрытый stdin — сигнал остановки
    let d = tauri::async_runtime::spawn_blocking(move || {
        let d = rx.recv_timeout(std::time::Duration::from_secs(10)).unwrap_or(0.0);
        let _ = child.wait();
        d
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(d)
}

// ---------------------------------------------------------------- Студия Shorts

/// Где в кадре главное (лицо или объект) — для авто-кадрирования 9:16.
#[tauri::command]
pub async fn jc_track(path: String, from: f64, dur: f64) -> Result<String, String> {
    let args = vec!["--track-in".into(), path, "--from".into(), from.to_string(), "--dur".into(), dur.to_string(), "--rate".into(), "6".into()];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    Ok(String::from_utf8_lossy(&out).to_string())
}

/// Картинка баннера на этом Mac (Image Playground).
#[tauri::command]
pub async fn jc_gen_image(prompt: String, style: String, out: String) -> Result<(), String> {
    let args = vec!["--gen-image".into(), prompt, "--style".into(), style, "--out".into(), out];
    tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    Ok(())
}

/// Тексты баннера на этом Mac (Apple Foundation Models): JSON {title, subtitle, cta}.
#[tauri::command]
pub async fn jc_gen_text(about: String) -> Result<String, String> {
    let args = vec!["--gen-text".into(), about];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_bytes(args)).await.map_err(|e| e.to_string())??;
    Ok(String::from_utf8_lossy(&out).to_string())
}

fn accounts_file(app: &tauri::AppHandle) -> Result<String, String> {
    Ok(crate::files::data_file(app, "accounts.json")?.to_string_lossy().to_string())
}

/// Записать файл с секретами атомарно и с правами 600.
fn write_secret(path: &std::path::Path, text: &str) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Вход в YouTube или TikTok через браузер (ключ приложения — ваш, из Google Cloud / TikTok for Developers).
#[tauri::command]
pub async fn jc_oauth(app: tauri::AppHandle, provider: String, client_id: String, client_secret: String) -> Result<String, String> {
    let store = accounts_file(&app)?;
    let args = vec!["--oauth".into(), provider, "--client-id".into(), client_id, "--store".into(), store];
    let out = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let mut cmd = Command::new(jcenc_path()?);
        cmd.args(&args).env("JC_OAUTH_SECRET", client_secret);
        let o = cmd.output().map_err(|e| e.to_string())?;
        if !o.status.success() {
            return Err(String::from_utf8_lossy(&o.stderr).trim().to_string());
        }
        Ok(o.stdout)
    })
    .await
    .map_err(|e| e.to_string())??;
    let s = String::from_utf8_lossy(&out).to_string();
    Ok(s.lines().last().unwrap_or("").to_string())
}

/// Вошедшие аккаунты: {"youtube": "имя канала", "tiktok": "…"} (без ключей).
#[tauri::command]
pub fn jc_accounts(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let p = accounts_file(&app)?;
    let v: serde_json::Value = std::fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(serde_json::json!({}));
    let mut out = serde_json::Map::new();
    if let Some(o) = v.as_object() {
        for (k, a) in o {
            out.insert(k.clone(), serde_json::json!({ "name": a.get("name").cloned().unwrap_or_default(), "client": a.get("client").cloned().unwrap_or_default() }));
        }
    }
    Ok(serde_json::Value::Object(out))
}

#[tauri::command]
pub fn jc_logout(app: tauri::AppHandle, provider: String) -> Result<(), String> {
    let p = accounts_file(&app)?;
    let mut v: serde_json::Value = std::fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(serde_json::json!({}));
    if let Some(o) = v.as_object_mut() {
        o.remove(&provider);
    }
    write_secret(std::path::Path::new(&p), &serde_json::to_string_pretty(&v).unwrap())
}

#[derive(Clone, serde::Serialize)]
struct UploadProgress {
    provider: String,
    p: f64,
}

/// Загрузить ролик: YouTube (по ссылке) или TikTok (в черновики). Прогресс — событием «upload-progress».
#[tauri::command]
pub async fn jc_upload(app: tauri::AppHandle, provider: String, file: String, title: String, desc: String, tags: String, paid: bool) -> Result<String, String> {
    use std::io::BufRead;
    use tauri::Emitter;
    let store = accounts_file(&app)?;
    let exe = jcenc_path()?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut child = Command::new(exe)
            .args(["--upload", &provider, "--file", &file, "--store", &store, "--title", &title, "--desc", &desc, "--tags", &tags, "--privacy", "unlisted", "--paid", if paid { "1" } else { "0" }])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let out = std::io::BufReader::new(child.stdout.take().unwrap());
        let mut last = String::new();
        for l in out.lines().map_while(Result::ok) {
            if let Some(p) = l.strip_prefix("progress ") {
                let _ = app.emit("upload-progress", UploadProgress { provider: provider.clone(), p: p.trim().parse().unwrap_or(0.0) });
            } else {
                last = l;
            }
        }
        let mut err = String::new();
        if let Some(mut e) = child.stderr.take() {
            let _ = e.read_to_string(&mut err);
        }
        let st = child.wait().map_err(|e| e.to_string())?;
        if st.success() {
            Ok(last)
        } else {
            Err(err.trim().trim_start_matches("jcenc: ").to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------- ChatGPT, Gemini и озвучка рекламы

fn read_secret_key(app: &tauri::AppHandle, file: &str) -> Option<String> {
    let p = crate::files::data_file(app, file).ok()?;
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(p).ok()?).ok()?;
    v.get("key").and_then(|k| k.as_str()).map(|s| s.to_string()).filter(|s| !s.is_empty())
}

fn openai_key(app: &tauri::AppHandle) -> Option<String> {
    read_secret_key(app, "openai.json")
}

fn gemini_key(app: &tauri::AppHandle) -> Option<String> {
    read_secret_key(app, "gemini.json")
}

/// jcenc с ключами ИИ в окружении (не в аргументах — их видно в списке процессов).
fn jcenc_ai(openai: Option<String>, gemini: Option<String>, args: Vec<String>) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new(jcenc_path()?);
    cmd.args(&args);
    if let Some(k) = openai {
        cmd.env("OPENAI_API_KEY", k);
    }
    if let Some(k) = gemini {
        cmd.env("GEMINI_API_KEY", k);
    }
    let out = cmd.output().map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().trim_start_matches("jcenc: ").to_string());
    }
    Ok(out.stdout)
}

/// Сохранить ключ ChatGPT (OpenAI) в папке программы (права 600); пустой — удалить.
#[tauri::command]
pub fn ai_key_set(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let p = crate::files::data_file(&app, "openai.json")?;
    let key = key.trim().to_string();
    if key.is_empty() {
        let _ = std::fs::remove_file(&p);
        return Ok(());
    }
    write_secret(&p, &serde_json::json!({ "key": key }).to_string())
}

/// Есть ли ключ ChatGPT: последние 4 символа или null.
#[tauri::command]
pub fn ai_key_status(app: tauri::AppHandle) -> Option<String> {
    openai_key(&app).map(|k| k.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect())
}

/// Сохранить ключ Google Gemini в папке программы (права 600); пустой — удалить.
#[tauri::command]
pub fn gemini_key_set(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let p = crate::files::data_file(&app, "gemini.json")?;
    let key = key.trim().to_string();
    if key.is_empty() {
        let _ = std::fs::remove_file(&p);
        return Ok(());
    }
    write_secret(&p, &serde_json::json!({ "key": key }).to_string())
}

/// Есть ли ключ Google Gemini: последние 4 символа или null.
#[tauri::command]
pub fn gemini_key_status(app: tauri::AppHandle) -> Option<String> {
    gemini_key(&app).map(|k| k.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect())
}

/// Тексты рекламы от ChatGPT: JSON {title, subtitle, cta, voice}.
#[tauri::command]
pub async fn jc_ai_text(app: tauri::AppHandle, about: String) -> Result<String, String> {
    let key = openai_key(&app);
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_ai(key, None, vec!["--ai-text".into(), about])).await.map_err(|e| e.to_string())??;
    Ok(String::from_utf8_lossy(&out).to_string())
}

/// Картинка рекламы от ChatGPT → PNG out.
#[tauri::command]
pub async fn jc_ai_image(app: tauri::AppHandle, about: String, out: String) -> Result<(), String> {
    let key = openai_key(&app);
    tauri::async_runtime::spawn_blocking(move || jcenc_ai(key, None, vec!["--ai-image".into(), about, "--out".into(), out])).await.map_err(|e| e.to_string())??;
    Ok(())
}

/// Тексты рекламы от Gemini: JSON {title, subtitle, cta, voice}.
#[tauri::command]
pub async fn jc_gem_text(app: tauri::AppHandle, about: String) -> Result<String, String> {
    let key = gemini_key(&app);
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_ai(None, key, vec!["--gem-text".into(), about])).await.map_err(|e| e.to_string())??;
    Ok(String::from_utf8_lossy(&out).to_string())
}

/// Картинка рекламы от Gemini (Nano Banana 2.1, 9:16) → PNG out.
#[tauri::command]
pub async fn jc_gem_image(app: tauri::AppHandle, about: String, out: String) -> Result<(), String> {
    let key = gemini_key(&app);
    tauri::async_runtime::spawn_blocking(move || jcenc_ai(None, key, vec!["--gem-image".into(), about, "--out".into(), out])).await.map_err(|e| e.to_string())??;
    Ok(())
}

/// Видео рекламы 9:16 от Gemini (Omni 1.2 Flash) → MP4 out. Возвращает длительность, с.
#[tauri::command]
pub async fn jc_gem_video(app: tauri::AppHandle, about: String, dur: f64, out: String) -> Result<f64, String> {
    let key = gemini_key(&app);
    let args = vec!["--gem-video".into(), about, "--dur".into(), dur.to_string(), "--out".into(), out];
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_ai(None, key, args)).await.map_err(|e| e.to_string())??;
    let s = String::from_utf8_lossy(&out);
    s.lines().last().and_then(|l| l.strip_prefix("done ")).and_then(|v| v.trim().parse().ok()).ok_or_else(|| "видео не получилось".to_string())
}

/// Озвучка: engine gemini (Gemini 3.8 TTS), openai (голос ChatGPT) или mac (системный голос). Возвращает длительность, с.
#[tauri::command]
pub async fn jc_tts(app: tauri::AppHandle, text: String, out: String, engine: String, voice: Option<String>) -> Result<f64, String> {
    let oai = if engine == "openai" { openai_key(&app) } else { None };
    let gem = if engine == "gemini" { gemini_key(&app) } else { None };
    let mut args = vec!["--tts".into(), text, "--out".into(), out, "--engine".into(), engine];
    if let Some(v) = voice.filter(|v| !v.is_empty()) {
        args.push("--voice".into());
        args.push(v);
    }
    let out = tauri::async_runtime::spawn_blocking(move || jcenc_ai(oai, gem, args)).await.map_err(|e| e.to_string())??;
    let s = String::from_utf8_lossy(&out);
    s.lines().last().and_then(|l| l.strip_prefix("done ")).and_then(|v| v.trim().parse().ok()).ok_or_else(|| "озвучка не получилась".to_string())
}

#[cfg(test)]
mod tests {
    use super::{commit_render_file, remove_render_file};
    use std::fs;

    #[test]
    fn writer_side_files_stay_private_and_disappear_on_abort_and_success() {
        let d = tempfile::tempdir().unwrap();
        let out = d.path().join("фильм.mov");
        let unrelated = d.path().join("фильм.mov.sb-original");
        std::fs::write(&out, b"old").unwrap();
        std::fs::write(&unrelated, b"mine").unwrap();
        for success in [false, true] {
            let job = super::RenderDraft::new(out.to_str().unwrap()).unwrap();
            let scratch = job.dir.path().to_owned();
            std::fs::create_dir(scratch.join(".jc-writer-X")).unwrap();
            std::fs::write(scratch.join(".jc-writer-X/video.mov.sb-123"), b"temp").unwrap();
            std::fs::write(job.path(), b"final").unwrap();
            if success { job.publish().unwrap(); } else { drop(job); }
            assert!(!scratch.exists());
            assert_eq!(std::fs::read(&out).unwrap(), if success { &b"final"[..] } else { &b"old"[..] });
            assert_eq!(std::fs::read(&unrelated).unwrap(), b"mine");
        }
    }

    #[test]
    fn proxy_is_only_visible_after_success() {
        let dir = std::env::temp_dir().join(format!("jc-proxy-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let out = dir.join("cache.mp4");
        let draft = super::ProxyDraft::new(&out);
        fs::write(&draft.0, "partial").unwrap();
        let temp = draft.0.clone();
        drop(draft);
        assert!(!temp.exists() && !out.exists());
        let draft = super::ProxyDraft::new(&out);
        fs::write(&draft.0, "").unwrap();
        assert!(draft.finish(&out).is_err());
        assert!(!out.exists());
        let draft = super::ProxyDraft::new(&out);
        fs::write(&draft.0, "ready").unwrap();
        draft.finish(&out).unwrap();
        assert_eq!(fs::read_to_string(&out).unwrap(), "ready");
        fs::remove_file(out).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn batch_export_preserves_a_file_created_during_render() {
        let dir = std::env::temp_dir().canonicalize().unwrap().join(format!("jc-batch-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("ролик.mp4").to_string_lossy().to_string();
        let temp = dir.join(".jc-render-test.mp4").to_string_lossy().to_string();
        fs::write(&temp, "render").unwrap();
        fs::write(&path, "other").unwrap();
        assert!(commit_render_file(temp.clone(), path.clone(), true).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "other");
        fs::remove_file(&path).unwrap();
        commit_render_file(temp, path.clone(), true).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "render");
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn cancelled_and_incomplete_renders_preserve_previous_file() {
        let dir = std::env::temp_dir().canonicalize().unwrap().join(format!("jc-render-test-{}", std::process::id()));
        fs::create_dir(&dir).unwrap();
        let path = dir.join("готовый.mp4").to_string_lossy().to_string();
        let temp = dir.join(".jc-render-test.mp4").to_string_lossy().to_string();
        fs::write(&path, "original").unwrap();
        fs::write(&temp, "partial").unwrap();
        remove_render_file(temp.clone());
        assert!(!std::path::Path::new(&temp).exists());
        assert!(commit_render_file(temp.clone(), path.clone(), false).is_err());
        fs::write(&temp, "").unwrap();
        assert!(commit_render_file(temp.clone(), path.clone(), false).is_err());
        remove_render_file(path.clone());
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        fs::write(&temp, "complete").unwrap();
        commit_render_file(temp, path.clone(), false).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "complete");
        fs::remove_file(path).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
