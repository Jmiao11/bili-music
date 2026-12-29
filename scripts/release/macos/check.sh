#!/usr/bin/env bash
# 在较旧的 macOS 上确认：不信任这张证书的电脑也能通过 codesign 校验，改过内容的应用仍会被拒绝。
set -euo pipefail
bash scripts/release/macos/prepare.sh
app="$RUNNER_TEMP/Check.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
echo 'int main(void) { return 0; }' | clang -x c - -o "$app/Contents/MacOS/check"
echo original > "$app/Contents/Resources/data.txt"
plutil -create xml1 "$app/Contents/Info.plist"
plutil -insert CFBundleIdentifier -string com.bili.music.check "$app/Contents/Info.plist"
plutil -insert CFBundleExecutable -string check "$app/Contents/Info.plist"
plutil -insert CFBundlePackageType -string APPL "$app/Contents/Info.plist"
bash scripts/release/macos/codesign --force -s - --options runtime "$app"
bash scripts/release/macos/verify.sh "$app"
"$app/Contents/MacOS/check"
echo changed > "$app/Contents/Resources/data.txt"
if /usr/bin/codesign --verify --deep --strict "$app"; then echo "::error::改过内容的应用通过了校验"; exit 1; fi
echo "macOS $(sw_vers -productVersion)：未受信任的自签名应用能通过校验，改过内容会被拒绝。" | tee -a "$GITHUB_STEP_SUMMARY"
