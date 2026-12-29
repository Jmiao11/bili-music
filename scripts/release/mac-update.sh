#!/usr/bin/env bash
set -euo pipefail
case "$(uname -m)" in
  arm64) arch=arm64; platform=darwin-aarch64; signature=$ARM_SIG; wrong=$INTEL_SIG ;;
  x86_64) arch=x64; platform=darwin-x86_64; signature=$INTEL_SIG; wrong=$ARM_SIG ;;
  *) exit 1 ;;
esac
[[ -n $signature && -n $wrong && $signature != "$wrong" ]]
out="release-assets/$arch"
name="Bili-Music-v$VERSION-macos-$arch.app.tar.gz"
work=$BILI_UPDATE_SMOKE_DIR
web="$work/web"
mount="$work/mount"
mkdir -p "$web" "$mount"
cp "$out/$name" "$web/"
installed=$(mktemp -d /Applications/bili-ci.XXXXXX)
app="$installed/Bili Music Update Test.app"
cleanup() {
  if [[ -n ${pid:-} ]] && kill -0 "$pid" 2>/dev/null; then kill "$pid"; fi
  if [[ -n ${server:-} ]]; then kill "$server"; fi
  if [[ -n ${mounted:-} ]]; then hdiutil detach "$mount"; fi
  if [[ -d $app ]]; then chflags nouchg "$app"; fi
  rm -rf "$installed"
}
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -mountpoint "$mount" "$out/OLD-Bili-Music-v$BASE_VERSION-macos-$arch.dmg"
mounted=true
ditto "$mount/Bili Music Update Test.app" "$app"
hdiutil detach "$mount"
mounted=
verify() {
  codesign --verify --deep --strict "$app"
  [[ $(plutil -extract CFBundleShortVersionString raw -o - "$app/Contents/Info.plist") == "$1" ]]
}
verify "$BASE_VERSION"

# 只开放合成的发布信息和本次构建的包，不提供密钥、状态文件和目录外的文件。
serve_manifest() {
  jq -n --arg v "$VERSION" --arg platform "$platform" --arg sig "$1" --arg url "$BILI_UPDATE_TEST_DOWNLOADS/$name" \
    '{version:$v, platforms:{($platform):{signature:$sig, url:$url}}}' > "$web/latest.json"
  jq -n --arg v "$VERSION" --arg name "$name" --argjson size "$(stat -f%z "$web/$name")" --argjson manifest "$(stat -f%z "$web/latest.json")" \
    '{tag_name:("update-test-v"+$v), draft:false, prerelease:true, assets:[
      {name:$name,state:"uploaded",size:$size},{name:"latest.json",state:"uploaded",size:$manifest}]}' > "$web/release"
}
serve_manifest "$wrong"
python3 -m http.server "${BILI_UPDATE_TEST_DOWNLOADS##*:}" --bind 127.0.0.1 --directory "$web" &
server=$!
curl -fsS --retry 5 --retry-connrefused "$BILI_UPDATE_TEST_RELEASE" > /dev/null

run_old() {
  rm -f "$work/result.json"
  HTTP_PROXY=http://127.0.0.1:1 HTTPS_PROXY=http://127.0.0.1:1 NO_PROXY=127.0.0.1 \
    "$app/Contents/MacOS/bili-music-update-test" > "$work/app.log" 2>&1 &
  pid=$!
  for ((i=0; i<120; i++)); do
    if [[ -s $work/result.json ]] && ! kill -0 "$pid" 2>/dev/null; then
      wait "$pid"
      pid=
      jq -e --arg v "$1" --arg pattern "$2" '.version == $v and (.result | test($pattern))' "$work/result.json" || {
        cat "$work/result.json"; exit 1;
      }
      verify "$1"
      return
    fi
    sleep 1
  done
  echo "::error::未在限时内收到 $1 的界面就绪和更新结果"
  exit 1
}

# 同一把密钥签的另一个架构的签名必须被拒绝。
run_old "$BASE_VERSION" '^download:.*签名'
serve_manifest "$signature"
# 只锁定旧应用目录项，让下载与解包成功，但操作系统拒绝交换。
chflags uchg "$app"
run_old "$BASE_VERSION" '^install:.*(App 管理|权限|替换应用)'
chflags nouchg "$app"
# 再次启动旧版，只有更新器实际重启的新版能回报新版本号。
run_old "$VERSION" '^latest$'
echo '已验证错误签名拒绝、替换失败后重开旧版、更新并自动重启到新版。' >> "$GITHUB_STEP_SUMMARY"
