#!/usr/bin/env bash
# 准备签名证书和 rcodesign，放在 $RUNNER_TEMP/mac-sign。同一个任务里只准备一次，新旧版和两种芯片共用一张证书。
# 正式构建用 MACOS_CERTIFICATE_BASE64 和 MACOS_CERTIFICATE_PASSWORD，测试构建生成一次性证书。
set -euo pipefail
umask 077
dir="$RUNNER_TEMP/mac-sign"
if [[ -s $dir/sha1 ]]; then exit 0; fi
rm -rf "$dir"
mkdir -p "$dir"
openssl="$(brew --prefix openssl@3)/bin/openssl"
if [[ $TEST_BUILD == true ]]; then
  "$openssl" req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=Bili Music Update Test" \
    -addext 'basicConstraints=critical,CA:FALSE' -addext 'keyUsage=critical,digitalSignature' \
    -addext 'extendedKeyUsage=critical,codeSigning' -keyout "$dir/key.pem" -out "$dir/cert.pem"
  cat "$dir/key.pem" "$dir/cert.pem" > "$dir/identity.pem"
else
  [[ -n ${MACOS_CERTIFICATE_BASE64:-} && -n ${MACOS_CERTIFICATE_PASSWORD:-} ]] || {
    echo "::error::正式构建缺少 macOS 签名证书 MACOS_CERTIFICATE_BASE64 或 MACOS_CERTIFICATE_PASSWORD"; exit 1;
  }
  printf '%s' "$MACOS_CERTIFICATE_BASE64" | "$openssl" base64 -d -A -out "$dir/cert.p12"
  printf '%s' "$MACOS_CERTIFICATE_PASSWORD" > "$dir/password"
  "$openssl" pkcs12 -in "$dir/cert.p12" -passin "file:$dir/password" -nodes -legacy -out "$dir/identity.pem"
fi
"$openssl" x509 -in "$dir/identity.pem" -noout -checkend 0
"$openssl" x509 -in "$dir/identity.pem" -noout -ext extendedKeyUsage | grep -q "Code Signing"

name=apple-codesign-0.29.0-aarch64-apple-darwin
curl -fsSL --retry 3 -o "$dir/tool.tgz" "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/$name.tar.gz"
echo "d1a532150adaf90048260d76359261aa716abafc45c53c5dc18845029184334a  $dir/tool.tgz" | shasum -a 256 -c -
tar -xzf "$dir/tool.tgz" -C "$dir" --strip-components=1
chmod 700 "$dir/rcodesign"
# 最后写指纹，中途失败时下次重新准备。
"$openssl" x509 -in "$dir/identity.pem" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d ':\n' | tr A-F a-f > "$dir/sha1"
