#!/usr/bin/env bash
# Сборка подписанного релиза macOS: .dmg для установки + .app.tar.gz/.sig для автообновления.
#   PUBLISH=1 scripts/release.sh 1.0.2 "Что нового"
# Переменные: UPDATE_BASE_URL — откуда приложение будет качать обновление
#   (по умолчанию GitHub Releases jurasCode/jurascodec, для отправки укажите PUBLISH=1),
#   TAURI_KEY_FILE — приватный ключ подписи (по умолчанию ~/.tauri/jurascodec.key).
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=${1:?укажите версию, например 0.1.1}
NOTES=${2:-"JurasCodec $VERSION"}
export PATH="$HOME/.local/node/bin:$HOME/.cargo/bin:$PATH"

PUBLISH=${PUBLISH:-0}
fail_release() { printf '%s\n' "$*" >&2; exit 1; }
[[ "$VERSION" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail_release "Неверная версия"
[[ "$PUBLISH" == 0 || "$PUBLISH" == 1 ]] || fail_release "PUBLISH должен быть 0 или 1"
TAG="v$VERSION"
FILES=(app/package.json app/package-lock.json app/src-tauri/tauri.conf.json app/src-tauri/Cargo.toml app/src-tauri/Cargo.lock app/public/licenses.txt)
if [[ "$PUBLISH" == 1 ]]; then
  BASE=$(git rev-parse --verify HEAD)
  BRANCH=$(git symbolic-ref --quiet --short HEAD) || fail_release "Выберите ветку релиза"
  STATUS=$(git status --porcelain --untracked-files=normal)
  [[ -z "$STATUS" ]] || fail_release "Сначала зафиксируйте нужные исходники и проверьте чистоту рабочей копии"
  if git show-ref --verify --quiet "refs/tags/$TAG"; then fail_release "Тег $TAG уже существует"; fi
  REMOTE=$(git ls-remote --tags origin "refs/tags/$TAG")
  [[ -z "$REMOTE" ]] || fail_release "На сервере уже есть тег $TAG"
  GH="${GH_BIN:-$(command -v gh || echo "$HOME/.local/bin/gh")}"
fi
if [[ "${CHECK_ONLY:-0}" == 1 ]]; then printf 'Проверка пройдена для %s\n' "$TAG"; exit 0; fi
KEY_FILE="${TAURI_KEY_FILE:-$HOME/.tauri/jurascodec.key}"
[[ -s "$KEY_FILE" ]] || fail_release "Не найден ключ подписи обновления"
(cd app && npm run lint && node_modules/.bin/tsc -b && npm test)
node scripts/set-version.mjs "$VERSION"
node scripts/gen-notices.mjs   # лицензии сторонних компонентов (THIRD_PARTY_NOTICES)
(
  TAURI_SIGNING_PRIVATE_KEY="$(cat "$KEY_FILE")"
  export TAURI_SIGNING_PRIVATE_KEY
  export TAURI_SIGNING_PRIVATE_KEY_PASSWORD="${TAURI_SIGNING_PRIVATE_KEY_PASSWORD:-}"
  cd app && node_modules/.bin/tauri build --ci --bundles app
)

B=app/src-tauri/target/release/bundle
OUT=releases/v$VERSION
mkdir -p "$OUT"
# установщик DMG: программа + ярлык «Программы». Собирается hdiutil напрямую — без AppleScript/Finder,
# который зависал без доступа к экрану
STAGE=$(mktemp -d)
trap 'rm -rf -- "$STAGE"' EXIT
cp -R "$B/macos/JurasCodec.app" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -quiet -volname "JurasCodec" -srcfolder "$STAGE" -ov -format UDZO "$OUT/JurasCodec_${VERSION}_aarch64.dmg"
cp "$B/macos/JurasCodec.app.tar.gz" "$OUT/JurasCodec_${VERSION}_aarch64.app.tar.gz"
cp "$B/macos/JurasCodec.app.tar.gz.sig" "$OUT/JurasCodec_${VERSION}_aarch64.app.tar.gz.sig"
node scripts/make-manifest.mjs "$VERSION" "$NOTES"
ls -lh "$OUT"

if [[ "$PUBLISH" == 1 ]]; then
  [[ "$(git rev-parse HEAD)" == "$BASE" && "$(git symbolic-ref --quiet --short HEAD)" == "$BRANCH" ]] || fail_release "Ветка изменилась во время сборки"
  git diff --cached --quiet || fail_release "Во время сборки появились индексированные изменения"
  git add -- "${FILES[@]}"
  STATUS=$(git ls-files --others --exclude-standard)
  [[ -z "$STATUS" ]] && git diff --quiet || fail_release "Проверьте посторонние изменения после сборки"
  if ! git diff --cached --quiet; then
    git diff --cached --stat
    git commit -m "Релиз $VERSION" -- "${FILES[@]}"
  fi
  git tag "$TAG"
  git push --atomic origin "HEAD:refs/heads/$BRANCH" "refs/tags/$TAG:refs/tags/$TAG"
  ASSET="$OUT/JurasCodec_${VERSION}_aarch64"
  "$GH" release create "$TAG" "$ASSET.dmg" "$ASSET.app.tar.gz" "$ASSET.app.tar.gz.sig" "$OUT/latest.json" \
    --verify-tag --title "JurasCodec $VERSION" --notes "$NOTES" --latest
  "$GH" release view "$TAG" --json url --jq .url
fi
