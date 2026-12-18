//! Нативная оболочка JurasCodec.
//!
//! Сейчас: окно приложения, нативное меню macOS с системными сочетаниями (⌘N, ⌘O, ⌘S…),
//! которые браузер перехватить не даёт. Пункты меню отправляются во фронтенд событием `menu`
//! с id команды из реестра `app/src/lib/hotkeys.ts`.
//! Дальше сюда переедут: медиадвижок (VideoToolbox), рендер (Metal), экспорт.

mod encoder;
mod files;
mod updates;

use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{Emitter, Manager};

/// Пункт меню: (id команды, подпись, сочетание).
const FILE_ITEMS: &[(&str, &str, &str)] = &[
    ("project.new", "Новый проект", "CmdOrCtrl+N"),
    ("project.open", "Открыть проект…", "CmdOrCtrl+O"),
    ("project.save", "Сохранить", "CmdOrCtrl+S"),
    ("project.saveAs", "Сохранить как…", "CmdOrCtrl+Shift+S"),
    ("project.import", "Импорт медиа…", "CmdOrCtrl+I"),
    ("project.render", "Рендер как…", "CmdOrCtrl+Shift+R"),
    ("project.props", "Свойства проекта…", "Alt+Enter"),
];

const VIEW_ITEMS: &[(&str, &str, &str)] = &[
    ("help.shortcuts", "Горячие клавиши", "F1"),
];

/// Проверка пути записи/удаления: только абсолютный путь в пользовательских папках или /tmp, без системных каталогов и файлов секретов.
pub(crate) fn check_write_path(path: &str) -> Result<(), String> {
    let p = std::path::Path::new(path);
    if !p.is_absolute() || path.contains("/../") || path.ends_with("/..") {
        return Err("недопустимый путь файла".into());
    }
    if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
        if name == "openai.json" || name == "gemini.json" || name == "accounts.json" {
            return Err("запись в служебный файл запрещена".into());
        }
    }
    let ok_prefix = std::env::var("HOME")
        .map(|h| path.starts_with(&format!("{h}/")))
        .unwrap_or(false)
        || path.starts_with("/Volumes/")
        || path.starts_with("/tmp/")
        || path.starts_with("/private/tmp/")
        || path.starts_with("/private/var/folders/");
    if !ok_prefix {
        return Err("запись за пределы пользовательских папок запрещена".into());
    }
    Ok(())
}

/// Потоковая запись: кусок байт в файл по смещению (x-path, x-offset; x-offset «0» с x-truncate — новый файл).
/// Рендер VP9 и WAV пишет файл частями, не держа его целиком в памяти.
#[tauri::command]
fn file_write_at(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    use std::io::{Seek, SeekFrom, Write};
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("ожидались двоичные данные".into());
    };
    let h = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let path = percent_encoding::percent_decode_str(&h("x-path").ok_or("не указан путь")?)
        .decode_utf8()
        .map_err(|e| e.to_string())?
        .to_string();
    check_write_path(&path)?;
    let offset: u64 = h("x-offset").and_then(|v| v.parse().ok()).unwrap_or(0);
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(h("x-truncate").is_some())
        .open(&path)
        .map_err(|e| format!("не удалось открыть файл: {e}"))?;
    f.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    f.write_all(data).map_err(|e| format!("не удалось записать файл: {e}"))
}

/// Запись файла, выбранного в нативном диалоге. Тело запроса — сырые байты,
/// путь передаётся в заголовке `x-path` (URI-кодирование, чтобы поддержать кириллицу).
#[tauri::command]
fn save_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("ожидались двоичные данные".into());
    };
    let raw = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or("не указан путь")?;
    let path = percent_encoding::percent_decode_str(raw)
        .decode_utf8()
        .map_err(|e| e.to_string())?;
    check_write_path(path.as_ref())?;
    // атомарная запись: сначала во временный файл рядом, затем переименование —
    // сбой или нехватка места посреди записи не испортят существующий файл
    let target = std::path::Path::new(path.as_ref());
    if let Some(dir) = target.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = target.with_file_name(format!(
        ".{}.jc-tmp",
        target.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()
    ));
    std::fs::write(&tmp, data).map_err(|e| format!("не удалось записать файл: {e}"))?;
    std::fs::rename(&tmp, target).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("не удалось записать файл: {e}")
    })
}

#[tauri::command]
fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(updates::Pending::default())
        .manage(files::PendingOpen::default())
        .manage(files::QuitAllowed::default())
        .manage(encoder::Encoder::default())
        .manage(encoder::Recorder::default())
        .invoke_handler(tauri::generate_handler![
            app_version,
            save_file,
            file_write_at,
            updates::check_update,
            updates::install_update,
            updates::restart_app,
            files::read_text,
            files::grade_cube,
            files::stat_paths,
            files::find_files,
            files::take_pending_open,
            files::reveal_in_finder,
            files::open_url,
            files::stills_dir,
            encoder::proxy_existing,
            encoder::make_proxy,
            encoder::clear_proxy_cache,
            encoder::jc_probe,
            encoder::jc_audio,
            encoder::jc_audio_batch,
            encoder::jc_peaks,
            encoder::jc_peak,
            encoder::jc_stabilize,
            encoder::jc_transcribe,
            encoder::jc_record_start,
            encoder::jc_record_stop,
            encoder::jc_track,
            encoder::jc_gen_image,
            encoder::jc_gen_text,
            encoder::jc_oauth,
            encoder::jc_accounts,
            encoder::jc_logout,
            encoder::jc_upload,
            encoder::ai_key_set,
            encoder::ai_key_status,
            encoder::gemini_key_set,
            encoder::gemini_key_status,
            encoder::jc_ai_text,
            encoder::jc_ai_image,
            encoder::jc_gem_text,
            encoder::jc_gem_image,
            encoder::jc_gem_video,
            encoder::jc_tts,
            encoder::commit_render_file,
            encoder::remove_render_file,
            encoder::system_memory,
            files::locate_files,
            files::app_file_read,
            files::app_file_write,
            files::app_file_remove,
            files::rotate_backups,
            files::quit_app,
            files::app_log,
            files::find_projects,
            encoder::jc_enc_start,
            encoder::jc_enc_write,
            encoder::jc_enc_finish,
            encoder::jc_enc_cancel
        ])
        .setup(|app| {
            let handle = app.handle();
            // автоочистка кэша прокси в фоне — не задерживает запуск
            let h2 = handle.clone();
            std::thread::spawn(move || encoder::clean_proxy_cache(&h2));

            let app_menu = SubmenuBuilder::new(handle, "JurasCodec")
                .about(None)
                .item(&MenuItemBuilder::with_id("app.checkUpdates", "Проверить обновления…").build(handle)?)
                .separator()
                .services()
                .separator()
                .hide()
                .hide_others()
                .show_all()
                .separator()
                .quit()
                .build()?;

            let mut file = SubmenuBuilder::new(handle, "Файл");
            for (id, label, acc) in FILE_ITEMS {
                file = file.item(&MenuItemBuilder::with_id(*id, *label).accelerator(*acc).build(handle)?);
            }
            let file = file.separator().close_window().build()?;

            // Стандартное меню «Правка» нужно, чтобы ⌘C/⌘V/⌘Z работали в полях ввода WebView.
            let edit = SubmenuBuilder::new(handle, "Правка")
                .undo()
                .redo()
                .separator()
                .cut()
                .copy()
                .paste()
                .select_all()
                .build()?;

            let mut view = SubmenuBuilder::new(handle, "Вид");
            for (id, label, acc) in VIEW_ITEMS {
                view = view.item(&MenuItemBuilder::with_id(*id, *label).accelerator(*acc).build(handle)?);
            }
            let view = view.separator().fullscreen().build()?;

            let window = SubmenuBuilder::new(handle, "Окно").minimize().maximize().build()?;

            let menu = MenuBuilder::new(handle)
                .items(&[&app_menu, &file, &edit, &view, &window])
                .build()?;
            app.set_menu(menu)?;

            app.on_menu_event(|app, event| {
                let _ = app.emit("menu", event.id().0.as_str());
            });

            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_title("JurasCodec");
                // JC_SELFTEST=/папка — самопроверка рендера, JC_UPDATETEST=/папка — обновлений (только в отладочной сборке)
                #[cfg(debug_assertions)]
                {
                    let test = std::env::var("JC_SELFTEST")
                        .map(|d| format!("selftest={d}"))
                        .or_else(|_| std::env::var("JC_UPDATETEST").map(|d| format!("updatetest={d}")))
                        .or_else(|_| std::env::var("JC_MEDIATEST").map(|d| format!("mediatest={d}")))
                        .or_else(|_| std::env::var("JC_CODECTEST").map(|d| format!("codectest={d}")));
                    if let Ok(hash) = test {
                        let js = format!(
                            "location.hash = {}; location.reload()",
                            serde_json::to_string(&hash).unwrap_or_default()
                        );
                        let w2 = w.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_secs(3));
                            let _ = w2.eval(&js);
                        });
                    }
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("не удалось запустить JurasCodec")
        .run(|app, event| {
            // ⌘Q и закрытие окна: сначала интерфейс спрашивает про несохранённые изменения
            if let tauri::RunEvent::ExitRequested { api, .. } = &event {
                let allowed = app
                    .try_state::<files::QuitAllowed>()
                    .map(|s| s.0.load(std::sync::atomic::Ordering::SeqCst))
                    .unwrap_or(true);
                if !allowed {
                    api.prevent_exit();
                    let _ = app.emit("quit-requested", ());
                }
            }
            // macOS: двойной щелчок по .jcproj или перетаскивание на значок в Dock
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                if let Some(state) = app.try_state::<files::PendingOpen>() {
                    state.0.lock().unwrap().extend(paths.clone());
                }
                let _ = app.emit("open-files", paths);
            }
        });
}
