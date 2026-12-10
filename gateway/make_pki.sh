#!/usr/bin/env bash
# Stage 9 Task 9.1 (M1): EC P-256 PKI for grp3 — one CA, one server cert, one client cert per identity.
#
#   bash gateway/make_pki.sh [PKI_DIR]          (default: ~/grp3-pki, OUTSIDE the repo)
#
# Output (never commit any of it — the CA key signs every identity):
#   ca/ca.key  ca/ca.crt  ca/index.txt  ca/serial  ca/crlnumber  ca/openssl.cnf   (stays on this laptop)
#   pi/        files to copy to the Raspberry Pi  (~/pki on the Pi)
#   esp32/     files for the git-ignored secrets.h of each node
#
# Safe to re-run: existing keys/certs are kept, only missing ones are created.
set -euo pipefail
export MSYS2_ARG_CONV_EXCL="*"   # Git Bash on Windows: don't rewrite "/CN=..." into a path

PKI="${1:-$HOME/grp3-pki}"
SERVER_SAN="DNS:gw.grp3.lab,DNS:localhost,IP:127.0.0.1,IP:100.71.50.103"
CLIENTS="sensor01 sensor02 dashboard bridge logshipper"
DAYS=825

mkdir -p "$PKI"/{ca,certs,pi,esp32}
cd "$PKI"
umask 077

# ── CA database + config (lets `openssl ca` sign, revoke and issue a CRL for M11) ──
[ -f ca/index.txt ] || : > ca/index.txt
[ -f ca/serial ]    || echo 1000 > ca/serial
[ -f ca/crlnumber ] || echo 1000 > ca/crlnumber
cat > ca/openssl.cnf <<EOF
[ ca ]
default_ca = grp3
[ grp3 ]
dir              = ./ca            # relative: the script cd-s into $PKI
database         = \$dir/index.txt
serial           = \$dir/serial
crlnumber        = \$dir/crlnumber
new_certs_dir    = ./certs
certificate      = \$dir/ca.crt
private_key      = \$dir/ca.key
default_md       = sha256
default_days     = $DAYS
default_crl_days = 30
policy           = any
unique_subject   = no
copy_extensions  = none
[ any ]
commonName       = supplied
organizationName = optional
[ server_ext ]
basicConstraints     = critical,CA:FALSE
keyUsage             = critical,digitalSignature
extendedKeyUsage     = serverAuth
subjectAltName       = $SERVER_SAN
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
[ client_ext ]
basicConstraints     = critical,CA:FALSE
keyUsage             = critical,digitalSignature
extendedKeyUsage     = clientAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
EOF

# ── Root CA ──
if [ ! -f ca/ca.key ]; then
  openssl ecparam -name prime256v1 -genkey -noout -out ca/ca.key
  openssl req -new -x509 -sha256 -days 3650 -key ca/ca.key -out ca/ca.crt \
    -subj "/O=grp3/CN=grp3 Cold-Chain Root CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign"
  echo "created CA"
fi

issue() {  # issue <name> <ext>
  local n=$1 ext=$2
  [ -f "certs/$n.crt" ] && { echo "keep  $n"; return; }
  openssl ecparam -name prime256v1 -genkey -noout -out "certs/$n.key"
  openssl req -new -sha256 -key "certs/$n.key" -out "certs/$n.csr" -subj "/O=grp3/CN=$n"
  openssl ca -batch -config ca/openssl.cnf -extensions "$ext" -notext \
    -in "certs/$n.csr" -out "certs/$n.crt" 2>/dev/null
  rm -f "certs/$n.csr"
  echo "issued $n"
}

issue server server_ext
for c in $CLIENTS; do issue "$c" client_ext; done

# Empty CRL so Mosquitto can use `crlfile` from day one (revocation drill M11 updates it)
openssl ca -config ca/openssl.cnf -gencrl -out ca/ca.crl 2>/dev/null

# ── Bundles ──
cp ca/ca.crt ca/ca.crl pi/
for n in server dashboard bridge logshipper sensor01 sensor02; do cp certs/$n.crt certs/$n.key pi/; done
cp ca/ca.crt esp32/
for n in sensor01 sensor02; do cp certs/$n.crt certs/$n.key esp32/; done
# Ready-to-paste secrets.h block per node (contains the node's private key: secrets.h only)
for n in sensor01 sensor02; do
  {
    echo "// Stage 9 mTLS for $n — paste into firmware/*/secrets.h (git-ignored). Never commit."
    echo '#define BROKER_TLS_NAME "gw.grp3.lab"'
    printf 'const char* CA_CERT = R"EOF(\n%s\n)EOF";\n'     "$(cat ca/ca.crt)"
    printf 'const char* CLIENT_CERT = R"EOF(\n%s\n)EOF";\n' "$(cat certs/$n.crt)"
    printf 'const char* CLIENT_KEY = R"EOF(\n%s\n)EOF";\n'  "$(cat certs/$n.key)"
  } > esp32/${n}_tls.h
done

echo
echo "PKI ready in $PKI"
for n in server $CLIENTS; do
  printf '  %-11s ' "$n"; openssl x509 -in certs/$n.crt -noout -subject -enddate | tr '\n' ' '; echo
done
openssl x509 -in certs/server.crt -noout -ext subjectAltName | tail -1
for n in server $CLIENTS; do openssl verify -CAfile ca/ca.crt certs/$n.crt >/dev/null; done && echo "all certificates verify against ca.crt"
