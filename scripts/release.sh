#!/usr/bin/env bash
# Сборка подписанного релиза macOS: .dmg для установки + .app.tar.gz/.sig для автообновления.
#   scripts/release.sh 0.1.1 "Что нового"
# Переменные: UPDATE_BASE_URL — откуда приложение будет качать обновление
#   (по умолчанию GitHub Releases jurasCode/jurascodec; PUBLISH=0 — собрать без публикации),
#   TAURI_KEY_FILE — приватный ключ подписи (по умолчанию ~/.tauri/jurascodec.key).
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=${1:?укажите версию, например 0.1.1}
NOTES=${2:-"JurasCodec $VERSION"}
export PATH="$HOME/.local/node/bin:$HOME/.cargo/bin:$PATH"

(cd app && npx tsc -b && npx vitest run)   # проверка типов и тесты: при ошибке релиз не собирается
node scripts/set-version.mjs "$VERSION"
node scripts/gen-notices.mjs   # лицензии сторонних компонентов (THIRD_PARTY_NOTICES)
export TAURI_SIGNING_PRIVATE_KEY="$(cat "${TAURI_KEY_FILE:-$HOME/.tauri/jurascodec.key}")"
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
(cd app && npx tauri build --bundles app)

B=app/src-tauri/target/release/bundle
OUT=releases/v$VERSION
mkdir -p "$OUT"
# установщик DMG: программа + ярлык «Программы». Собирается hdiutil напрямую — без AppleScript/Finder,
# который зависал без доступа к экрану
STAGE=$(mktemp -d)
cp -R "$B/macos/JurasCodec.app" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname "JurasCodec" -srcfolder "$STAGE" -ov -format UDZO "$OUT/JurasCodec_${VERSION}_aarch64.dmg"
rm -rf "$STAGE"
cp "$B/macos/JurasCodec.app.tar.gz" "$OUT/JurasCodec_${VERSION}_aarch64.app.tar.gz"
cp "$B/macos/JurasCodec.app.tar.gz.sig" "$OUT/JurasCodec_${VERSION}_aarch64.app.tar.gz.sig"
node scripts/make-manifest.mjs "$VERSION" "$NOTES"
ls -lh "$OUT"

# публикация на GitHub Releases (пропустить: PUBLISH=0)
if [ "${PUBLISH:-1}" = "1" ]; then
  GH="${GH_BIN:-$(command -v gh || echo "$HOME/.local/bin/gh")}"
  git add -A && git commit -q -m "Релиз $VERSION" || true
  git tag -f "v$VERSION"
  git push -q origin HEAD "v$VERSION" --force
  "$GH" release create "v$VERSION" "$OUT"/*.dmg "$OUT"/*.tar.gz "$OUT"/*.sig "$OUT/latest.json" \
    --title "JurasCodec $VERSION" --notes "$NOTES" --latest
  echo "опубликовано: $("$GH" release view "v$VERSION" --json url --jq .url)"
fi
