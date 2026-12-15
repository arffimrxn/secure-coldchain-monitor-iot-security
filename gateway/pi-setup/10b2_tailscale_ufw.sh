#!/usr/bin/env bash
# Stage 10 step B2 (M5): make ufw also filter Tailscale traffic.
# By default tailscaled puts "-A INPUT -j ts-input" (-i tailscale0 -j ACCEPT) BEFORE ufw, so every tailnet device
# reaches every port (seen in 71_nmap: 3389 xrdp and 7070 AnyDesk open over Tailscale). "nodivert" keeps
# Tailscale's chains but stops that jump; ufw's tailscale0 rules (22, 1880, 8883) then decide.
#   sudo bash 10b2_tailscale_ufw.sh            apply (reverts itself after 10 min unless confirmed)
#   sudo bash 10b2_tailscale_ufw.sh --confirm  keep it
#   sudo bash 10b2_tailscale_ufw.sh --undo     back to Tailscale's default
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
case "${1:-}" in
  --confirm) systemctl stop grp3-ts-rollback.timer 2>/dev/null || true; echo "kept: netfilter-mode=nodivert"; exit 0;;
  --undo)    tailscale set --netfilter-mode=on; echo "Tailscale netfilter back to default"; exit 0;;
esac
LAN=$(ip -4 route | awk '$3=="wlan0" && /proto kernel/ {print $1; exit}'); [ -n "$LAN" ] || LAN=192.168.0.0/24
ufw allow from "$LAN" to any port 3389 proto tcp comment 'xrdp remote desktop LAN only'
systemctl stop grp3-ts-rollback.timer 2>/dev/null || true
systemd-run --quiet --unit=grp3-ts-rollback --on-active=10min /usr/bin/tailscale set --netfilter-mode=on
tailscale set --netfilter-mode=nodivert
sleep 2
echo; echo "--- INPUT chain (expect NO '-j ts-input' line):"; iptables -S INPUT
echo; tailscale status --self --peers=false | head -1
echo; echo ">>> Reverts in 10 minutes unless you run:  sudo bash $0 --confirm"
