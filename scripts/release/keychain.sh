#!/usr/bin/env bash
set -euo pipefail
umask 077
work=$(mktemp -d "$RUNNER_TEMP/keychain.XXXXXX")
kc="$work/probe.keychain-db"
openssl="$(brew --prefix openssl@3)/bin/openssl"
password=$("$openssl" rand -hex 24)
security create-keychain -p "$password" "$kc"
trap 'security delete-keychain "$kc"; rm -rf "$work"' EXIT
security unlock-keychain -p "$password" "$kc"
for version in 1 2; do
  clang -DVERSION=$version -framework Security -Wno-deprecated-declarations \
    scripts/release/keychain-probe.c -o "$work/v$version"
done

probe() {
  local title=$1 identity=$2 bin="$work/probe" result
  for version in 1 2; do
    # 用原子替换保持程序路径不变，也避免内核复用同一 inode 的代码签名缓存。
    cp "$work/v$version" "$work/next"
    codesign --force --keychain "$kc" --identifier com.bili.music.keychain-probe --sign "$identity" "$work/next"
    mv -f "$work/next" "$bin"
    codesign --verify --strict "$bin"
    if [[ $version == 1 ]]; then
      "$bin" "$kc" "$title" write
      "$bin" "$kc" "$title" read
    elif "$bin" "$kc" "$title" read; then
      result="第二版无需交互即可读取第一版写入的条目"
    elif [[ $? == 2 ]]; then
      result="第二版无法在禁止交互时读取第一版的条目"
    else
      echo "::error::$title 钥匙串实验异常，不能据此判断兼容性"
      exit 1
    fi
  done
  printf -- '- %s：%s。\n' "$title" "$result" | tee -a "$GITHUB_STEP_SUMMARY"
}

echo '### 两版原生探针的钥匙串访问（同路径、同标识、禁止交互）' >> "$GITHUB_STEP_SUMMARY"
probe '临时签名' '-'
identity="Bili Music CI Probe"
"$openssl" req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$identity" \
  -addext 'basicConstraints=critical,CA:FALSE' -addext 'keyUsage=critical,digitalSignature' \
  -addext 'extendedKeyUsage=critical,codeSigning' -keyout "$work/key.pem" -out "$work/cert.pem"
"$openssl" pkcs12 -export -legacy -inkey "$work/key.pem" -in "$work/cert.pem" -out "$work/cert.p12" -passout pass:
security import "$work/cert.p12" -k "$kc" -P "" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$kc" > /dev/null
probe '同一张自签名证书' "$identity"
