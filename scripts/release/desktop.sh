#!/usr/bin/env bash
# 每次调用只打一个架构。测试版在同一 runner 上共用一次性密钥。
set -euo pipefail
arch=$1
out="release-assets/$arch"
mkdir -p "$out"
tmp=$RUNNER_TEMP
if [[ $arch == windows ]]; then tmp=$(cygpath -m "$tmp"); fi
mode=release
binary=bili-music
product="Bili Music"
versions=("$VERSION")
args=(--ci)
signed=true
if [[ $arch != windows && $MACOS_IN_APP_UPDATE == false ]]; then signed=false; fi
if [[ $TEST_BUILD == true ]]; then
  mode=test
  versions=("$BASE_VERSION" "$VERSION")
  binary=bili-music-update-test
  product="Bili Music Update Test"
  args+=(--features update-test --config src-tauri/update-test.conf.json)
  if [[ $signed == true ]]; then
    umask 077
    key="$tmp/update-test.key"
    if [[ ! -f $key ]]; then tauri signer generate --ci --write-keys "$key" >/dev/null; fi
    export TAURI_SIGNING_PRIVATE_KEY="$key" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''
    TAURI_UPDATER_PUBKEY=$(cat "$key.pub")
  fi
fi

if [[ $arch != windows ]]; then
  # 系统按 SDK 版本决定窗口按钮和标题栏的样式。macos-15 默认是 SDK 15，这里固定用 26。
  export DEVELOPER_DIR=/Applications/Xcode_26.3.app/Contents/Developer
  bash scripts/release/macos/prepare.sh
fi

config="$tmp/updater-$arch.json"
if [[ $signed == true ]]; then
  endpoint=https://github.com/Jmiao11/bili-music/releases/latest/download/latest.json
  if [[ $TEST_BUILD == true ]]; then endpoint="$BILI_UPDATE_TEST_DOWNLOADS/latest.json"; fi
  jq -n --arg key "$TAURI_UPDATER_PUBKEY" --arg url "$endpoint" '
    {bundle:{createUpdaterArtifacts:true},plugins:{updater:{pubkey:($key | gsub("\\s";"")),endpoints:[$url]}}}
    | if ($url | startswith("http://127.0.0.1:")) then .plugins.updater.dangerousInsecureTransportProtocol=true else . end
  ' > "$config"
fi

for version in "${versions[@]}"; do
  prefix="Bili-Music-v$version"
  if [[ $version != "$VERSION" ]]; then prefix="OLD-$prefix"; fi
  if [[ $TEST_BUILD == true ]]; then
    # Vite 和 Rust 都从这份配置读取版本。只在 CI 的临时工作区改。
    jq --arg v "$version" '.version=$v' src-tauri/tauri.conf.json > "$tmp/version.json"
    cp "$tmp/version.json" src-tauri/tauri.conf.json
  fi
  if [[ $arch == windows ]]; then
    exe="target/release/$binary.exe"
    if [[ $version == "$VERSION" ]]; then
      tauri build "${args[@]}" --no-bundle
      node scripts/check-update-source.ts "$mode" "$exe"
      EXE="$exe" ZIP="$out/$prefix-windows-x64.zip" pwsh -NoProfile -Command 'Compress-Archive -LiteralPath $env:EXE -DestinationPath $env:ZIP -ErrorAction Stop'
    fi
    tauri build "${args[@]}" --bundles nsis --config "$config"
    node scripts/check-update-source.ts "$mode" "$exe"
    installers=(target/release/bundle/nsis/*-setup.exe)
    [[ ${#installers[@]} == 1 && -s ${installers[0]} ]]
    artifact=${installers[0]}
    package="$out/$prefix-windows-x64-setup.exe"
    mv "$artifact" "$package"
  else
    case "$arch" in
      arm64) target=aarch64-apple-darwin; cpu=arm64 ;;
      x64) target=x86_64-apple-darwin; cpu=x86_64 ;;
      *) exit 1 ;;
    esac
    options=("--target" "$target")
    if [[ $signed == true ]]; then options+=(--config "$config"); fi
    PATH="$PWD/scripts/release/macos:$PATH" tauri build "${args[@]}" "${options[@]}"
    bundle="target/$target/release/bundle"
    app="$bundle/macos/$product.app"
    bash scripts/release/macos/verify.sh "$app"
    [[ $(lipo -archs "$app/Contents/MacOS/$binary") == "$cpu" ]] || { echo "::error::应用不是 $cpu 架构"; exit 1; }
    vtool -show-build "$app/Contents/MacOS/$binary" | grep -Eq '^ *sdk 26\.' || { echo "::error::应用没有使用 macOS 26 SDK"; exit 1; }
    node scripts/check-update-source.ts "$mode" "$app/Contents/MacOS/$binary"
    [[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist") == "$version" ]]
    mv "$bundle"/dmg/*.dmg "$out/$prefix-macos-$arch.dmg"
    artifact="$app.tar.gz"
    if [[ $signed == true && $version == "$VERSION" ]]; then
      package="$out/$prefix-macos-$arch.app.tar.gz"
      mv "$artifact" "$package"
    fi
  fi
  if [[ $signed == true && $version == "$VERSION" ]]; then
    signature=$(tr -d '\r\n' < "$artifact.sig")
    [[ -n $signature ]]
    printf 'signature=%s\n' "$signature" >> "$GITHUB_OUTPUT"
    node --input-type=module - "$package" <<'NODE' >> "$GITHUB_OUTPUT"
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
const hash = createHash("sha256");
for await (const chunk of createReadStream(process.argv[2])) hash.update(chunk);
console.log("sha256=" + hash.digest("hex"));
NODE
  fi
done
