#!/usr/bin/env bash
set -euo pipefail
ANDROID_CERT_SHA256=71310b0d41c11b445fdb6cceff1febc428eb04bab06fc105c5b9fcebb3e6888a
project=src-tauri/gen/android
out=release-assets/android
tools="$ANDROID_HOME/build-tools/36.0.0"
mode=release
id=io.github.jmiao11.music
versions=("$VERSION")
if [[ $TEST_BUILD == true ]]; then
  mode=test
  id=$id.updatetest
  versions=("$BASE_VERSION" "$VERSION")
fi
mkdir -p "$out"
for version in "${versions[@]}"; do
  prefix=""
  if [[ $version != "$VERSION" ]]; then prefix=OLD-; fi
  if [[ $TEST_BUILD == true ]]; then
    jq --arg v "$version" '.version=$v' src-tauri/tauri.conf.json > "$RUNNER_TEMP/version.json"
    cp "$RUNNER_TEMP/version.json" src-tauri/tauri.conf.json
    npm run build:android -- --update-test
  else
    npm run build:android
  fi
  name="Bili-Music-v$version-android-arm64.apk"
  apk="$project/build/app/outputs/apk/release/$name"
  [[ -s $apk ]] || { echo "::error::缺少指定版本的签名包 ${name}，拒绝测试签名"; exit 1; }
  certs=$("$tools/apksigner" verify --print-certs "$apk")
  digest=$(sed -n 's/^Signer #[0-9]* certificate SHA-256 digest: //p' <<< "$certs")
  [[ $digest =~ ^[0-9a-f]{64}$ ]] || { echo "::error::APK 签名证书数量或格式错误"; exit 1; }
  if [[ $TEST_BUILD == true ]]; then
    [[ $digest != "$ANDROID_CERT_SHA256" && $digest == "${test_cert:-$digest}" ]] || { echo "::error::测试包证书错误"; exit 1; }
    test_cert=$digest
  elif [[ $digest != "$ANDROID_CERT_SHA256" ]]; then
    echo "::error::APK 与正式版证书不一致"; exit 1
  fi
  package=$("$tools/aapt2" dump badging "$apk" | sed -n '1p')
  [[ $package == "package: name='$id' "* && $package == *"versionName='$version'"* ]] || { echo "::error::APK 包名或版本错误"; exit 1; }
  unzip -p "$apk" lib/arm64-v8a/libbili_music_lib.so > "$RUNNER_TEMP/libbili_music_lib.so"
  alignments=$("$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf" -lW "$RUNNER_TEMP/libbili_music_lib.so" | awk '$1=="LOAD" {print $NF}')
  [[ -n $alignments ]] || { echo "::error::主程序没有 LOAD 段"; exit 1; }
  for align in $alignments; do
    [[ $align =~ ^0x[[:xdigit:]]+$ ]] && (( align >= 16384 )) || { echo "::error::LOAD 段未按 16 KB 对齐：$align"; exit 1; }
  done
  node scripts/check-update-source.ts "$mode" "$RUNNER_TEMP/libbili_music_lib.so"
  mv "$apk" "$out/$prefix$name"
done
