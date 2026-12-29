#!/usr/bin/env bash
# 实验：第二版程序能否不弹窗读到第一版写入的钥匙串条目。只用临时钥匙串，结论写进工作流摘要。
# macOS 自带 bash 3.2，变量后面紧跟中文时必须写成 ${name}。
set -euo pipefail
umask 077
case "$1" in
  adhoc) title="临时签名" ;;
  self) title="同一张自签名证书" ;;
  *) exit 1 ;;
esac
report() { printf '%s\n\n' "$1" | tee -a "$GITHUB_STEP_SUMMARY"; }

work=$(mktemp -d "$RUNNER_TEMP/keychain.XXXXXX")
kc="$work/probe.keychain-db"
stage="准备临时钥匙串"
result=
finish() {
  local status=$?
  security delete-keychain "$kc" || true
  rm -rf "$work"
  if [[ -n $result ]]; then
    report "**${title}：${result}。**"
  else
    report "**${title}：没有结论。${stage}失败，退出码 ${status}，详见步骤日志。**"
  fi
}
trap finish EXIT

report "#### ${title}"
password=$(openssl rand -hex 24)
security create-keychain -p "$password" "$kc"
security unlock-keychain -p "$password" "$kc"

id=com.bili.music.keychain-probe
if [[ $1 == self ]]; then
  stage="准备自签名证书"
  # codesign 只认系统信任的身份，新系统又不许脚本加信任。rcodesign 直接用 PEM 签名，和用户机器一样不信任这张证书。
  name=apple-codesign-0.29.0-aarch64-apple-darwin
  curl -fsSL --retry 3 -o "$work/tool.tgz" "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/$name.tar.gz"
  echo "d1a532150adaf90048260d76359261aa716abafc45c53c5dc18845029184334a  $work/tool.tgz" | shasum -a 256 -c -
  tar -xzf "$work/tool.tgz" -C "$work"
  openssl="$(brew --prefix openssl@3)/bin/openssl"
  "$openssl" genrsa -traditional -out "$work/key.pem" 2048
  "$openssl" req -new -x509 -key "$work/key.pem" -days 1 -subj "/CN=Bili Music CI Probe" \
    -addext 'basicConstraints=critical,CA:FALSE' -addext 'keyUsage=critical,digitalSignature' \
    -addext 'extendedKeyUsage=critical,codeSigning' -out "$work/cert.pem"
fi

for version in 1 2; do
  stage="编译或签名第 ${version} 版"
  clang -DVERSION=$version -framework Security -Wno-deprecated-declarations scripts/release/keychain-probe.c -o "$work/next"
  if [[ $1 == self ]]; then
    "$work/$name/rcodesign" sign --pem-file "$work/key.pem" --pem-file "$work/cert.pem" --timestamp-url none --binary-identifier "$id" "$work/next"
  else
    codesign --force --identifier "$id" --sign - "$work/next"
  fi
  # 替换同一路径的文件，避免内核复用同一 inode 的代码签名缓存。
  mv -f "$work/next" "$work/probe"
  requirement=$(codesign -d -r- "$work/probe" 2>/dev/null | sed 's/^# *//')
  report "第 ${version} 版的身份要求：\`${requirement}\`"
  check=$(codesign --verify --strict "$work/probe" 2>&1) && check="通过" || check="不通过，${check##*: }"
  report "第 ${version} 版 codesign 校验：${check}"
  if [[ $version == 1 ]]; then
    stage="第 1 版读写"
    "$work/probe" "$kc" "$title" write
    "$work/probe" "$kc" "$title" read
    continue
  fi
  stage="第 2 版读取"
  status=0
  "$work/probe" "$kc" "$title" read || status=$?
  case $status in
    0) result="第二版不弹窗就能读到第一版写入的条目" ;;
    2) result="第二版在禁止弹窗时读不到第一版写入的条目，用户会看到系统询问" ;;
    *) exit 1 ;;
  esac
done
