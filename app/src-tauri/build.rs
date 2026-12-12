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
    let mut args = vec!["swiftc", "-O", "-target", "arm64-apple-macos13.0"];
    args.extend_from_slice(&swift_files);
    args.extend_from_slice(&[
        "-o", &out,
        "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", "jcenc/Info.plist",
    ]);
    let status = Command::new("xcrun")
        // Info.plist внутри исполняемого файла: описание доступа к распознаванию речи (без него macOS не даст доступ)
        .args(&args)
        .status()
        .expect("нужны Xcode Command Line Tools (swiftc)");
    assert!(status.success(), "не удалось собрать кодировщик jcenc");
    tauri_build::build()
}
