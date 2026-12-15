#!/usr/bin/env bash
# Stage 12 M11 (Contain): load the new CRL into Mosquitto.   sudo bash 12_apply_crl.sh
# Expects the updated /home/pi/pki/ca.crl (copied from the laptop CA after revoke_cert.sh).
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
install -m 644 -o root -g mosquitto /home/pi/pki/ca.crl /etc/mosquitto/certs/ca.crl
systemctl restart mosquitto          # the CRL is read when the listener starts
sleep 2; systemctl is-active mosquitto
echo ">>> $(date '+%H:%M:%S') CRL loaded:"; openssl crl -in /etc/mosquitto/certs/ca.crl -noout -lastupdate -nextupdate
openssl crl -in /etc/mosquitto/certs/ca.crl -noout -text | grep -A1 "Serial Number" | sed 's/^ */  /'
