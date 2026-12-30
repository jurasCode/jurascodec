//! Работа с файлами: чтение проекта, проверка наличия медиа, поиск пропавших файлов,
//! открытие .jcproj из Finder (двойной щелчок / «Открыть с помощью»).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Файлы, переданные системой до того, как интерфейс был готов их принять.
#[derive(Default)]
pub struct PendingOpen(pub Mutex<Vec<String>>);

#[tauri::command]
pub fn read_text(path: String) -> Result<String, String> {
    if let Some(name) = Path::new(&path).file_name().and_then(|n| n.to_str()) {
        if name == "openai.json" || name == "gemini.json" || name == "accounts.json" {
            return Err("доступ к файлу запрещён".into());
        }
    }
    std::fs::read_to_string(&path).map_err(|e| format!("не удалось прочитать {path}: {e}"))
}

/// Размеры файлов (None — файла нет или это не файл).
#[tauri::command]
pub fn stat_paths(paths: Vec<String>) -> Vec<Option<u64>> {
    paths
        .iter()
        .map(|p| std::fs::metadata(p).ok().filter(|m| m.is_file()).map(|m| m.len()))
        .collect()
}

/// Тот же размер не гарантирует, что по пути по-прежнему лежит тот же исходник.
#[tauri::command]
pub fn source_versions(paths: Vec<String>) -> Vec<Option<String>> {
    paths.iter().map(|p| {
        let info = std::fs::metadata(p).ok().filter(|m| m.is_file() && m.len() > 0)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Some(format!("{}:{}:{}:{}:{}", info.dev(), info.ino(), info.len(), info.mtime(), info.mtime_nsec()))
        }
        #[cfg(not(unix))]
        {
            Some(format!("{}:{:?}", info.len(), info.modified().ok()?))
        }
    }).collect()
}

#[test]
fn detects_same_size_source_replacement() {
    let dir = tempfile::tempdir().unwrap();
    let src = dir.path().join("кадр.mov");
    let other = dir.path().join("другой.mov");
    std::fs::write(&src, b"aaaa").unwrap();
    let stamp = || source_versions(vec![src.to_string_lossy().to_string()]);
    let before = stamp();
    assert_eq!(before, stamp());
    std::fs::write(&other, b"bbbb").unwrap();
    std::fs::rename(&other, &src).unwrap();
    assert_ne!(before, stamp());
    std::fs::remove_file(src.as_path()).unwrap();
    assert_eq!(stamp(), vec![None]);
}

/// Рекурсивный поиск файлов по имени в папке (глубина до 8 уровней).
#[tauri::command]
pub fn find_files(dir: String, names: Vec<String>) -> HashMap<String, String> {
    let mut found = HashMap::new();
    let mut want: Vec<String> = names;
    fn walk(dir: &Path, depth: u32, want: &mut Vec<String>, found: &mut HashMap<String, String>) {
        if depth > 8 || want.is_empty() {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        let mut subdirs: Vec<PathBuf> = Vec::new();
        for entry in rd.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            if p.is_dir() {
                subdirs.push(p);
            } else if let Some(i) = want.iter().position(|w| w == &name) {
                found.insert(want.remove(i), p.to_string_lossy().to_string());
            }
        }
        for d in subdirs {
            walk(&d, depth + 1, want, found);
        }
    }
    walk(Path::new(&dir), 0, &mut want, &mut found);
    found
}

/// Забрать файлы, которые система попросила открыть при запуске.
#[tauri::command]
pub fn take_pending_open(pending: tauri::State<'_, PendingOpen>) -> Vec<String> {
    std::mem::take(&mut *pending.0.lock().unwrap())
}

#[derive(serde::Deserialize)]
pub struct FileHint {
    name: String,
    size: u64,
}

/// Найти путь к файлу, перетащенному из Finder (браузерный движок даёт только имя и размер):
/// поиск Spotlight по точному имени, затем проверка размера.
#[tauri::command]
pub fn locate_files(items: Vec<FileHint>) -> Vec<Option<String>> {
    items
        .iter()
        .map(|it| {
            let query = format!("kMDItemFSName == \"{}\"", it.name.replace('\\', "\\\\").replace('"', "\\\""));
            let out = std::process::Command::new("/usr/bin/mdfind").arg(query).output().ok()?;
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .find(|p| std::fs::metadata(p).map(|m| m.is_file() && m.len() == it.size).unwrap_or(false))
                .map(str::to_string)
        })
        .collect()
}

/// Папка данных программы: ~/Library/Application Support/app.jurascodec.editor
pub(crate) fn data_file(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    use tauri::Manager;
    if name.contains('/') || name.contains("..") {
        return Err("недопустимое имя файла".into());
    }
    let mut dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    // отладочные сборки (разработка, самопроверки) не трогают данные установленной программы
    if cfg!(debug_assertions) {
        dir = dir.join("dev");
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(name))
}

/// Разрешённые имена для общих команд `app_file_*` (секреты `openai.json` и `accounts.json` закрыты от интерфейса).
const APP_FILES: &[&str] = &["settings.json", "autosave.jcproj"];

fn allowed_app_file(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    if !APP_FILES.contains(&name) {
        return Err("доступ к файлу запрещён".into());
    }
    data_file(app, name)
}

/// Прочитать служебный файл программы (настройки, автосохранение). None — файла ещё нет.
#[tauri::command]
pub fn app_file_read(app: tauri::AppHandle, name: String) -> Result<Option<String>, String> {
    let p = allowed_app_file(&app, &name)?;
    match std::fs::read_to_string(&p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Каждый клиент пишет собственный временный файл на том же томе.
/// Если запись или сброс на диск не удались, исходный файл остаётся целым.
pub(crate) fn atomic_write(path: &Path, data: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let dir = path.parent().unwrap_or(Path::new("."));
    let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.write_all(data)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(())
}

/// Записать служебный файл атомарно (через временный файл), чтобы сбой не испортил данные.
#[tauri::command]
pub fn app_file_write(app: tauri::AppHandle, name: String, text: String) -> Result<(), String> {
    let p = allowed_app_file(&app, &name)?;
    atomic_write(&p, text.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn app_file_remove(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let p = allowed_app_file(&app, &name)?;
    let _ = std::fs::remove_file(p);
    Ok(())
}

/// Резервные копии перед перезаписью проекта: «Имя.backup1.jcproj» — предыдущая версия,
/// «Имя.backup2.jcproj» — позапрошлая. Хранится не больше `keep` копий: самая старая удаляется.
#[tauri::command]
pub fn rotate_backups(path: String, keep: u32) -> Result<u32, String> {
    let src = Path::new(&path);
    if !src.is_file() || keep == 0 {
        return Ok(0);
    }
    let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = src.extension().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let dir = src.parent().unwrap_or(Path::new("."));
    let backup = |n: u32| dir.join(format!("{stem}.backup{n}.{ext}"));
    // Сначала полностью подготовить копию. При нехватке места сохранить обе старые версии.
    let mut copy = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    let mut input = std::fs::File::open(src).map_err(|e| e.to_string())?;
    std::io::copy(&mut input, &mut copy).map_err(|e| format!("не удалось скопировать проект: {e}"))?;
    copy.as_file().sync_all().map_err(|e| e.to_string())?;
    for n in (1..keep).rev() {
        if backup(n).exists() {
            std::fs::rename(backup(n), backup(n + 1)).map_err(|e| e.to_string())?;
        }
    }
    copy.persist(backup(1)).map_err(|e| format!("не удалось создать резервную копию: {e}"))?;
    Ok((1..=keep).filter(|n| backup(*n).exists()).count() as u32)
}

#[test]
fn backup_versions_and_failed_write() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("Проект.jcproj");
    for i in 0..4 {
        rotate_backups(p.to_string_lossy().to_string(), 2).unwrap();
        atomic_write(&p, &[i; 500_000]).unwrap();
    }
    for (name, value) in [("Проект.jcproj",3),("Проект.backup1.jcproj",2),("Проект.backup2.jcproj",1)] {
        assert_eq!(std::fs::read(dir.path().join(name)).unwrap(), vec![value; 500_000]);
    }
    let folder = dir.path().join("folder");
    std::fs::create_dir(&folder).unwrap();
    assert!(atomic_write(&folder, b"failed").is_err());
    assert!(folder.is_dir());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 4);
}

#[test]
fn concurrent_saves_cannot_mix_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path().join("test.jcproj");
    std::thread::scope(|scope| {
        for value in 1..=8 {
            let path = &p;
            scope.spawn(move || atomic_write(path, &vec![value; 250_000]).unwrap());
        }
    });
    let result = std::fs::read(p).unwrap();
    assert_eq!(result.len(), 250_000);
    assert!(result.iter().all(|v| *v == result[0]));
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
}

/// Разрешение на выход после того, как интерфейс спросил про несохранённые изменения.
#[derive(Default)]
pub struct QuitAllowed(pub std::sync::atomic::AtomicBool);

#[tauri::command]
pub fn quit_app(app: tauri::AppHandle, allowed: tauri::State<'_, QuitAllowed>) {
    allowed.0.store(true, std::sync::atomic::Ordering::SeqCst);
    app.exit(0);
}

/// Дописать строку в журнал программы (debug.log в папке данных, не больше ~1 МБ).
#[tauri::command]
pub fn app_log(app: tauri::AppHandle, line: String) -> Result<(), String> {
    use std::io::Write;
    let p = data_file(&app, "debug.log")?;
    if std::fs::metadata(&p).map(|m| m.len() > 1_000_000).unwrap_or(false) {
        let _ = std::fs::rename(&p, p.with_extension("log.old"));
    }
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&p).map_err(|e| e.to_string())?;
    writeln!(f, "{line}").map_err(|e| e.to_string())
}

#[derive(serde::Serialize)]
pub struct FoundProject {
    path: String,
    modified: u64,
}

/// Все проекты .jcproj на этом Mac (Spotlight), кроме резервных копий и служебных файлов.
#[tauri::command]
pub fn find_projects() -> Vec<FoundProject> {
    let Ok(out) = std::process::Command::new("/usr/bin/mdfind")
        .arg("kMDItemFSName == \"*.jcproj\"c")
        .output()
    else {
        return vec![];
    };
    let mut list: Vec<FoundProject> = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|p| !p.contains(".backup") && !p.contains("/Library/Application Support/") && !p.contains("/.Trash/"))
        .filter_map(|p| {
            let m = std::fs::metadata(p).ok()?;
            let modified = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as u64;
            m.is_file().then(|| FoundProject { path: p.to_string(), modified })
        })
        .collect();
    list.sort_by(|a, b| b.modified.cmp(&a.modified));
    list.truncate(30);
    list
}



/// Открыть папку с файлом в Finder и выделить файл (щелчок по уведомлению о готовом рендере).
#[tauri::command]
pub fn reveal_in_finder(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !p.is_absolute() {
        return Err("нужен абсолютный путь".into());
    }
    let mut cmd = std::process::Command::new("/usr/bin/open");
    if p.exists() { cmd.arg("-R").arg(p) } else { cmd.arg(p.parent().unwrap_or(p)) };
    cmd.spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Папка для стоп-кадров: рядом с проектом («<проект> — кадры») или в данных программы.
#[tauri::command]
pub fn stills_dir(app: tauri::AppHandle, project_path: Option<String>) -> Result<String, String> {
    let dir = match project_path.as_deref().map(std::path::Path::new) {
        Some(p) if p.is_absolute() => {
            let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "Проект".into());
            p.parent().ok_or("нет папки проекта")?.join(format!("{stem} — кадры"))
        }
        _ => data_file(&app, "stills")?,
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// Таблица грейда (.cube) для кодировщика: пишется в кэш программы один раз на набор настроек.
#[tauri::command]
pub fn grade_cube(app: tauri::AppHandle, name: String, text: String) -> Result<String, String> {
    use tauri::Manager;
    if name.contains('/') || name.contains("..") {
        return Err("недопустимое имя файла".into());
    }
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("grades");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let p = dir.join(&name);
    if !p.is_file() {
        let tmp = p.with_extension("tmp");
        std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &p).map_err(|e| e.to_string())?;
    }
    Ok(p.to_string_lossy().to_string())
}

/// Открыть страницу в браузере по умолчанию (только https).
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("разрешены только https-ссылки".into());
    }
    std::process::Command::new("open").arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

const MAX_MEDIA_CHUNK: usize = 2 * 1024 * 1024;

fn media_chunk(path: &Path, offset: u64, length: usize) -> Result<Vec<u8>, String> {
    use std::io::{Read, Seek, SeekFrom};
    if length == 0 || length > MAX_MEDIA_CHUNK {
        return Err("недопустимый размер блока".into());
    }
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let info = file.metadata().map_err(|e| e.to_string())?;
    if !info.is_file() || offset > info.len() || (length as u64) > info.len() - offset {
        return Err("файл недоступен или изменился во время чтения".into());
    }
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut bytes = vec![0; length];
    file.read_exact(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

/// Запасной канал чтения длинных файлов. Границы доступа совпадают с asset://.
#[tauri::command]
pub async fn read_media_chunk(app: tauri::AppHandle, path: String, offset: u64, length: usize) -> Result<tauri::ipc::Response, String> {
    use tauri::Manager;
    let allowed = app.asset_protocol_scope();
    tauri::async_runtime::spawn_blocking(move || {
        let path = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
        if !allowed.is_allowed(&path) || !matches!(ext.as_str(),
            "mp4" | "m4v" | "mov" | "webm" | "mkv" | "ogv" | "avi" | "mts" | "m2ts" | "3gp" | "hevc"
            | "mp3" | "wav" | "aac" | "m4a" | "flac" | "ogg" | "opus" | "aif" | "aiff" | "caf" | "wma") {
            return Err("запрошен недоступный медиафайл".into());
        }
        media_chunk(&path, offset, length).map(tauri::ipc::Response::new)
    }).await.map_err(|e| e.to_string())?
}

#[test]
fn reads_only_requested_media_range_above_four_gib() {
    use std::io::{Seek, SeekFrom, Write};
    let mut f = tempfile::NamedTempFile::new().unwrap();
    let offset = (1_u64 << 32) + 71;
    f.seek(SeekFrom::Start(offset)).unwrap();
    f.write_all(b"0123456789").unwrap();
    assert_eq!(media_chunk(f.path(), offset+3, 5).unwrap(), b"34567");
    assert!(media_chunk(f.path(), offset+3, 8).is_err());
    assert!(media_chunk(f.path(), u64::MAX, 1).is_err());
    assert!(media_chunk(f.path(), 0, MAX_MEDIA_CHUNK+1).is_err());
    assert!(media_chunk(f.path(), 0, 0).is_err());
}
