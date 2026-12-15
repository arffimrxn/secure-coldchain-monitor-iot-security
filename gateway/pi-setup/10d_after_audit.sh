#!/usr/bin/env bash
# Stage 10 AFTER evidence (71_/72_): run after 10a–10c.   sudo bash 10d_after_audit.sh
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
OUT=/home/pi/evidence; mkdir -p "$OUT"
ss -tlnp > "$OUT/71_ports_after.txt"
echo ">>> lynis audit (2-4 minutes)..."
lynis audit system --quick --no-colors > "$OUT/71_lynis_after.txt" 2>&1 || true
{
  echo "== Stage 10 hardening status — $(date '+%Y-%m-%d %H:%M:%S') =="
  echo; echo "--- ufw status verbose"; ufw status verbose
  echo; echo "--- fail2ban-client status sshd"; fail2ban-client status sshd
  echo; echo "--- sshd effective settings"; sshd -T | grep -E "^(passwordauthentication|kbdinteractiveauthentication|permitrootlogin|maxauthtries|logingracetime|x11forwarding) "
  echo; echo "--- services and the user they run as"
  for s in mosquitto nodered bridge logshipper fail2ban rpcbind; do
    printf '  %-11s %-9s user=%s\n' "$s" "$(systemctl is-active $s 2>/dev/null)" "$(systemctl show -p User --value $s 2>/dev/null)"
  done
  echo; echo "--- bridge / logshipper sandbox (systemd-analyze security, lower = safer)"
  for s in bridge logshipper; do printf '  %-11s ' $s; systemd-analyze security $s 2>/dev/null | tail -1; done
  echo; echo "--- unattended-upgrades"; cat /etc/apt/apt.conf.d/20auto-upgrades
  echo "  upgradable now: $(apt list --upgradable 2>/dev/null | grep -c upgradable)"
  echo; echo "--- lynis"; grep -E "Hardening index|Tests performed" "$OUT/71_lynis_after.txt"
} > "$OUT/72_hardening_status.txt" 2>&1
chown -R pi:pi "$OUT"
cat "$OUT/72_hardening_status.txt"
