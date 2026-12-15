#!/usr/bin/env bash
# Stage 9 Task 9.2 (M2, M3): Mosquitto mutual TLS on 8883 + per-identity ACL, plaintext 1883 closed.
#   sudo bash 09_mosquitto_mtls.sh          (certificates must already be in /home/pi/pki)
# Undo:  sudo bash 09_mosquitto_mtls.sh --undo   (puts the Stage 6 plaintext 1883 config back)
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
PKI=/home/pi/pki; C=/etc/mosquitto/certs; D=/etc/mosquitto/conf.d

if [ "${1:-}" = "--undo" ]; then
  rm -f $D/stage9-mtls.conf
  [ -f $D/stage6-plain.conf.disabled ] && mv $D/stage6-plain.conf.disabled $D/stage6-plain.conf
  systemctl restart mosquitto && echo "undone: back to plaintext 1883"; exit 0
fi

for f in ca.crt ca.crl server.crt server.key; do [ -f $PKI/$f ] || { echo "missing $PKI/$f"; exit 1; }; done
cp -a /etc/mosquitto /root/mosquitto-backup-$(date +%Y%m%d-%H%M%S)   # backup before changing

# server certificate: readable by the broker only
install -d -m 750 -o root -g mosquitto $C
install -m 644 -o root -g mosquitto $PKI/ca.crt $PKI/ca.crl $PKI/server.crt $C/
install -m 640 -o root -g mosquitto $PKI/server.key $C/

cat > /etc/mosquitto/acl.conf <<'ACL'
# Stage 9 ACL (M3) — username = certificate CN (use_identity_as_username). Default: deny.
user sensor01
topic write campus/sensor01/telemetry
topic read campus/sensor01/cmd

user sensor02
topic write campus/sensor02/telemetry
topic read campus/sensor02/cmd

user dashboard
topic read campus/+/telemetry
topic read secmon/#
topic write campus/sensor01/cmd

user bridge
topic read campus/+/telemetry

user logshipper
topic write secmon/gateway/alerts
ACL
chown root:mosquitto /etc/mosquitto/acl.conf; chmod 640 /etc/mosquitto/acl.conf

cat > $D/stage9-mtls.conf <<CONF
# Stage 9: mutual TLS only (M2). Every client needs a certificate signed by the grp3 CA.
listener 8883
cafile $C/ca.crt
certfile $C/server.crt
keyfile $C/server.key
crlfile $C/ca.crl
require_certificate true
use_identity_as_username true
tls_version tlsv1.2
allow_anonymous false
acl_file /etc/mosquitto/acl.conf
log_type error
log_type warning
log_type notice
log_type information
connection_messages true
log_timestamp_format %Y-%m-%d %H:%M:%S
CONF

# close plaintext 1883 (kept as .disabled for --undo)
[ -f $D/stage6-plain.conf ] && mv $D/stage6-plain.conf $D/stage6-plain.conf.disabled

grep -q "gw.grp3.lab" /etc/hosts || echo "127.0.0.1 gw.grp3.lab" >> /etc/hosts

# let user pi read the broker log (logshipper, evidence) without sudo
usermod -aG adm pi 2>/dev/null || true
chgrp adm /var/log/mosquitto/mosquitto.log 2>/dev/null && chmod 640 /var/log/mosquitto/mosquitto.log || true

systemctl restart mosquitto
sleep 2
systemctl is-active mosquitto
echo ">>> listening MQTT ports (expect ONLY 8883):"
ss -tln | grep -E ":(1883|8883)\b" || true
