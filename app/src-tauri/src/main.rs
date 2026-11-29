// Скрываем консольное окно в релизной сборке на Windows (на macOS не влияет).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    jurascodec_lib::run()
}
