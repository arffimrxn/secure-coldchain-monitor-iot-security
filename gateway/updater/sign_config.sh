#!/usr/bin/env bash
# Stage 9 Task 9.4 (M4): sign a config file with the offline ECDSA P-256 signing key.
#
#   bash gateway/updater/sign_config.sh <config.json> [SIGN_DIR]     (default: ~/grp3-pki/signing)
#
# First run creates SIGN_DIR/fw_sign.key (private — never leaves this laptop, never in git)
# and SIGN_DIR/fw_sign.pub (public — copy to the device/Pi next to updater.py).
# Writes <config.json>.sig next to the config (DER ECDSA signature over SHA-256).
set -euo pipefail
CFG=${1:?usage: sign_config.sh <config.json> [SIGN_DIR]}
DIR="${2:-$HOME/grp3-pki/signing}"
mkdir -p "$DIR"
if [ ! -f "$DIR/fw_sign.key" ]; then
  (umask 077; openssl ecparam -name prime256v1 -genkey -noout -out "$DIR/fw_sign.key")
  openssl ec -in "$DIR/fw_sign.key" -pubout -out "$DIR/fw_sign.pub" 2>/dev/null
  echo "created signing key pair in $DIR"
fi
openssl dgst -sha256 -sign "$DIR/fw_sign.key" -out "$CFG.sig" "$CFG"
echo "signed $CFG -> $CFG.sig"
