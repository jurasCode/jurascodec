#!/usr/bin/env bash
# Сборка подписанного релиза macOS: .dmg для установки + .app.tar.gz/.sig для автообновления.
#   scripts/release.sh 0.1.1 "Что нового"
# Переменные: UPDATE_BASE_URL — откуда приложение будет качать обновление
#   (локально http://localhost:8787, для GitHub: https://github.com/<владелец>/<репо>/releases/download),
#   TAURI_KEY_FILE — приватный ключ подписи (по умолчанию ~/.tauri/jurascodec.key).
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=${1:?укажите версию, например 0.1.1}
NOTES=${2:-"JurasCodec $VERSION"}
export PATH="$HOME/.local/node/bin:$HOME/.cargo/bin:$PATH"

node scripts/set-version.mjs "$VERSION"
export TAURI_SIGNING_PRIVATE_KEY="$(cat "${TAURI_KEY_FILE:-$HOME/.tauri/jurascodec.key}")"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
(cd app && npx tauri build --bundles app,dmg)

B=app/src-tauri/target/release/bundle
OUT=releases/v$VERSION
mkdir -p "$OUT"
cp "$B/dmg/JurasCodec_${VERSION}_aarch64.dmg" "$OUT/"
cp "$B/macos/JurasCodec.app.tar.gz" "$OUT/JurasCodec_${VERSION}_aarch64.app.tar.gz"
cp "$B/macos/JurasCodec.app.tar.gz.sig" "$OUT/JurasCodec_${VERSION}_aarch64.app.tar.gz.sig"
node scripts/make-manifest.mjs "$VERSION" "$NOTES"
ls -lh "$OUT"
