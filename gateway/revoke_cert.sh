#!/usr/bin/env bash
# Stage 12 M11 (Contain + Recover): revoke a compromised identity and issue its replacement.
#   bash gateway/revoke_cert.sh <name> [PKI_DIR]        e.g.  bash gateway/revoke_cert.sh sensor02
# - revokes certs/<name>.crt in the CA database (reason keyCompromise) and keeps it in certs/revoked/
# - re-runs make_pki.sh: issues a NEW key + cert for <name>, regenerates ca/ca.crl and the pi/ + esp32/ bundles
# Then copy pi/ca.crl + pi/<name>.* to the Pi and run gateway/pi-setup/12_apply_crl.sh there.
set -euo pipefail
export MSYS2_ARG_CONV_EXCL="*"
N=${1:?usage: revoke_cert.sh <name> [PKI_DIR]}
PKI="${2:-$HOME/grp3-pki}"
HERE=$(cd "$(dirname "$0")" && pwd)
cd "$PKI"
[ -f "certs/$N.crt" ] || { echo "no certs/$N.crt"; exit 1; }
SERIAL=$(openssl x509 -in "certs/$N.crt" -noout -serial | cut -d= -f2)
openssl ca -config ca/openssl.cnf -revoke "certs/$N.crt" -crl_reason keyCompromise 2>&1 | tail -1
mkdir -p certs/revoked
mv "certs/$N.crt" "certs/revoked/$N-$SERIAL.crt"
mv "certs/$N.key" "certs/revoked/$N-$SERIAL.key"
echo ">>> revoked $N (serial $SERIAL), old files in certs/revoked/"
bash "$HERE/make_pki.sh" "$PKI" | grep -E "issued|keep|verify"
echo ">>> new $N serial: $(openssl x509 -in certs/$N.crt -noout -serial | cut -d= -f2)"
echo ">>> CRL now lists:"; openssl crl -in ca/ca.crl -noout -text | grep -A2 "Serial Number" | sed 's/^ */  /'
