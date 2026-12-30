use std::process::Command;

fn main() {
    // jurasCodec: нативный кодировщик на Swift собирается вместе с программой (sidecar `jcenc`)
    let target = std::env::var("TARGET").unwrap_or_else(|_| "aarch64-apple-darwin".into());
    let out = format!("binaries/jcenc-{target}");
    let swift_files = [
        "jcenc/Common.swift",
        "jcenc/Audio.swift",
        "jcenc/Vision.swift",
        "jcenc/Cloud.swift",
        "jcenc/main.swift",
    ];
    for f in &swift_files {
        println!("cargo:rerun-if-changed={f}");
    }
    println!("cargo:rerun-if-changed=jcenc/Info.plist");
    std::fs::create_dir_all("binaries").expect("binaries");
    // Сборки Cargo с разными каталогами target могут идти одновременно.
    // До окончания линковки Tauri должна видеть прежний целый файл.
    let staging = tempfile::tempdir_in("binaries").expect("временная папка jcenc");
    let binary = staging.path().join("jcenc");
    let triple = match target.as_str() {
        "aarch64-apple-darwin" => "arm64-apple-macos13.0",
        "x86_64-apple-darwin" => "x86_64-apple-macos13.0",
        _ => panic!("неподдерживаемая платформа jcenc: {target}"),
    };
    let mut args = vec!["swiftc", "-O", "-target", triple];
    args.extend_from_slice(&swift_files);
    args.extend_from_slice(&[
        "-o", binary.to_str().expect("путь jcenc"),
        "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", "jcenc/Info.plist",
    ]);
    let status = Command::new("xcrun")
        // Info.plist внутри исполняемого файла: описание доступа к распознаванию речи (без него macOS не даст доступ)
        .args(&args)
        .status()
        .expect("нужны Xcode Command Line Tools (swiftc)");
    assert!(status.success(), "не удалось собрать кодировщик jcenc");
    std::fs::rename(binary, out).expect("установка собранного jcenc");
    tauri_build::build()
}
