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
