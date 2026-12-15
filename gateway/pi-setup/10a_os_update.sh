#!/usr/bin/env bash
# Stage 10 step A (M5): OS + package updates, automatic security updates.   sudo bash 10a_os_update.sh
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
export DEBIAN_FRONTEND=noninteractive
echo ">>> upgradable before: $(apt list --upgradable 2>/dev/null | grep -c upgradable)"
apt-get update
apt-get -y -o Dpkg::Options::=--force-confold full-upgrade      # keep our config files
apt-get -y install unattended-upgrades
echo 'APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";' > /etc/apt/apt.conf.d/20auto-upgrades
apt-get -y autoremove
echo ">>> upgradable after: $(apt list --upgradable 2>/dev/null | grep -c upgradable)"
if [ -f /var/run/reboot-required ]; then echo ">>> REBOOT NEEDED: sudo reboot   (wait ~1 min, Tailscale reconnects by itself)"; else echo ">>> no reboot needed"; fi
