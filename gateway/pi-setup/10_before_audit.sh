#!/usr/bin/env bash
# Stage 10 BEFORE evidence (70_): run BEFORE any hardening.   sudo bash 10_before_audit.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
OUT=/home/pi/evidence; mkdir -p "$OUT"
echo ">>> installing lynis (audit tool only, changes nothing else)"
apt-get update -qq && apt-get install -y -qq lynis >/dev/null
ss -tlnp > "$OUT/70_ports_before.txt"
echo ">>> lynis audit (2-4 minutes)..."
lynis audit system --quick --no-colors > "$OUT/70_lynis_before.txt" 2>&1 || true
chown -R pi:pi "$OUT"
echo; grep -E "Hardening index|Tests performed" "$OUT/70_lynis_before.txt" || true
echo ">>> saved in $OUT"
