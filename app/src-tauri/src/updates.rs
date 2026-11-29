//! Автообновление: проверка, загрузка с проверкой подписи (minisign) и установка.
//! Адрес манифеста `latest.json` задаётся из интерфейса (Параметры → Обновления),
//! поэтому канал можно сменить без пересборки.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct UpdateInfo {
    version: String,
    current: String,
    notes: Option<String>,
    date: Option<String>,
}

#[derive(Serialize, Clone)]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

fn is_local(u: &Url) -> bool {
    matches!(u.host_str(), Some("localhost") | Some("127.0.0.1"))
}

#[tauri::command]
pub async fn check_update(app: AppHandle, pending: State<'_, Pending>, url: String) -> Result<Option<UpdateInfo>, String> {
    let endpoint = Url::parse(&url).map_err(|e| format!("неверный адрес: {e}"))?;
    if endpoint.scheme() != "https" && !is_local(&endpoint) {
        return Err("адрес обновлений должен быть https (http разрешён только для localhost)".into());
    }
    // http допускается только для localhost (проверено выше); флаг dangerousInsecureTransportProtocol
    // в tauri.conf.json нужен плагину, остальные адреса отсекает проверка на https.
    let updater = app
        .updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?;
    let update = updater.check().await.map_err(|e| format!("не удалось проверить обновления: {e}"))?;
    let info = update.as_ref().map(|u| UpdateInfo {
        version: u.version.clone(),
        current: u.current_version.clone(),
        notes: u.body.clone(),
        date: u.date.map(|d| d.to_string()),
    });
    *pending.0.lock().unwrap() = update;
    Ok(info)
}

#[tauri::command]
pub async fn install_update(app: AppHandle, pending: State<'_, Pending>) -> Result<(), String> {
    let update = pending.0.lock().unwrap().take().ok_or("сначала проверьте обновления")?;
    let mut downloaded = 0u64;
    let emitter = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = emitter.emit("update-progress", Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(|e| format!("не удалось установить обновление: {e}"))
}

/// Перезапуск после установки обновления (вопрос о сохранении задаётся до установки).
#[tauri::command]
pub fn restart_app(app: AppHandle, allowed: State<'_, crate::files::QuitAllowed>) {
    allowed.0.store(true, std::sync::atomic::Ordering::SeqCst);
    app.restart();
}
