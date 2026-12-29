#!/usr/bin/env bash
# 用法：verify.sh <应用路径>。用系统 codesign 核对应用完整，并且由本次准备的证书签名。
set -euo pipefail
/usr/bin/codesign --verify --deep --strict "$1"
requirement=$(/usr/bin/codesign -d -r- "$1" 2>&1)
[[ $requirement == *"certificate root = H\"$(cat "$RUNNER_TEMP/mac-sign/sha1")\""* ]] || {
  echo "::error::应用不是用指定证书签名的：$requirement"; exit 1;
}
