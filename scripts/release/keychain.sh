#!/usr/bin/env bash
set -euo pipefail
umask 077
case "$1" in
  adhoc) title="临时签名"; identity=- ;;
  self) title="同一张自签名证书"; identity="Bili Music CI Probe" ;;
  *) exit 1 ;;
esac

report() { printf '\n%s\n\n' "$1" | tee -a "$GITHUB_STEP_SUMMARY"; }

stage="创建实验目录"
work=
rule=com.apple.trust-settings.admin
system=/Library/Keychains/System.keychain
restore_rule=false
remove_cert=false

restore_trust() {
  local failed=0
  if $remove_cert; then
    sudo -n /usr/bin/security remove-trusted-cert -d "$work/cert.pem" || failed=1
    sudo -n /usr/bin/security delete-certificate -Z "$fingerprint" "$system" || failed=1
    remove_cert=false
  fi
  if $restore_rule; then
    sudo -n /usr/bin/security authorizationdb write "$rule" < "$work/rule.plist" || failed=1
    restore_rule=false
  fi
  return "$failed"
}

finish() {
  local status=$?
  if ! restore_trust; then status=1; stage="$stage，且撤销信任或恢复授权规则"; fi
  if [[ -n $work ]]; then
    if [[ -f $kc ]] && ! security delete-keychain "$kc"; then status=1; stage="删除临时钥匙串"; fi
    if ! rm -rf "$work"; then status=1; stage="删除临时文件"; fi
  fi
  if [[ $status != 0 ]]; then
    report "**$title：没有结论**。$stage 失败（退出码 $status），详见步骤日志。"
  else
    report "**$title：$result。**"
  fi
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT TERM

report "#### $title"
work=$(mktemp -d "$RUNNER_TEMP/keychain.XXXXXX")
kc="$work/probe.keychain-db"
stage="创建或解锁临时钥匙串"
openssl="$(brew --prefix openssl@3)/bin/openssl"
password=$("$openssl" rand -hex 24)
security create-keychain -p "$password" "$kc"
security unlock-keychain -p "$password" "$kc"
stage="编译探针"
for version in 1 2; do
  clang -DVERSION=$version -framework Security -Wno-deprecated-declarations \
    scripts/release/keychain-probe.c -o "$work/v$version"
done

if [[ $1 == self ]]; then
  stage="生成或导入自签名证书"
  "$openssl" genrsa -traditional -out "$work/key.pem" 2048
  "$openssl" req -new -x509 -key "$work/key.pem" -days 1 -subj "/CN=$identity" \
    -addext 'basicConstraints=critical,CA:FALSE' -addext 'keyUsage=critical,digitalSignature' \
    -addext 'extendedKeyUsage=critical,codeSigning' -out "$work/cert.pem"
  security import "$work/key.pem" -k "$kc" -t priv -f openssl -T /usr/bin/codesign
  security import "$work/cert.pem" -k "$kc" -t cert -f x509
  security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$kc" > /dev/null
fi

sign_pair() {
  for version in 1 2; do
    codesign --force --keychain "$kc" --identifier com.bili.music.keychain-probe --sign "$identity" "$work/v$version" || return 1
  done
}

stage="直接签名"
if ! sign_pair; then
  [[ $1 == self && ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${RUNNER_OS:-} == macOS ]] || exit 1
  stage="准备临时签名信任"
  fingerprint=$("$openssl" x509 -in "$work/cert.pem" -noout -fingerprint -sha256 | cut -d= -f2 | tr -d :)
  [[ $fingerprint =~ ^[[:xdigit:]]{64}$ ]]
  sudo -n /usr/bin/security authorizationdb read "$rule" > "$work/rule.plist"
  plutil -lint "$work/rule.plist"
  restore_rule=true
  sudo -n /usr/bin/security authorizationdb write "$rule" allow
  remove_cert=true
  sudo -n /usr/bin/security add-trusted-cert -d -r trustRoot -p codeSign -k "$system" "$work/cert.pem"
  stage="临时信任后重新签名"
  sign_pair
  stage="撤销临时信任或恢复授权规则"
  restore_trust
  report "直接签名失败，两版均在临时信任下签名。已在读写前撤销信任并恢复授权规则。"
fi

bin="$work/probe"
for version in 1 2; do
  stage="验证第 $version 版签名"
  # 替换同一路径的文件，避免内核复用同一 inode 的代码签名缓存。
  mv -f "$work/v$version" "$bin"
  report "v$version designated requirement"
  codesign -d -r- "$bin" 2>&1 | sed '/^Executable=/d; s/^/    /' | tee -a "$GITHUB_STEP_SUMMARY"
  codesign --verify --strict "$bin"
  if [[ $version == 1 ]]; then
    stage="第一版写入"
    "$bin" "$kc" "$title" write | tee -a "$GITHUB_STEP_SUMMARY"
    stage="第一版回读"
    "$bin" "$kc" "$title" read | tee -a "$GITHUB_STEP_SUMMARY"
  else
    stage="第二版读取"
    if "$bin" "$kc" "$title" read | tee -a "$GITHUB_STEP_SUMMARY"; then
      result="第二版无需交互即可读取第一版写入的条目"
    elif [[ ${PIPESTATUS[0]} == 2 ]]; then
      result="第二版无法在禁止交互时读取第一版的条目"
    else
      exit 1
    fi
  fi
done
