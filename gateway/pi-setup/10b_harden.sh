#!/usr/bin/env bash
# Stage 10 step B (M5): firewall, SSH hardening, fail2ban, rpcbind off, bridge/logshipper as locked-down services.
#   sudo bash 10b_harden.sh            apply (firewall auto-disables after 10 min unless confirmed)
#   sudo bash 10b_harden.sh --confirm  keep the firewall (run after checking the dashboard + SSH still work)
#   sudo bash 10b_harden.sh --undo-firewall
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }

case "${1:-}" in
  --confirm) systemctl stop grp3-ufw-rollback.timer 2>/dev/null || true; echo "firewall kept"; ufw status verbose; exit 0;;
  --undo-firewall) ufw --force disable; echo "firewall disabled"; exit 0;;
esac

export DEBIAN_FRONTEND=noninteractive
apt-get -y -qq install ufw fail2ban python3-systemd python3-paho-mqtt python3-requests >/dev/null
LAN=$(ip -4 route | awk '$3=="wlan0" && /proto kernel/ {print $1; exit}')
[ -n "$LAN" ] || LAN=192.168.0.0/24
echo ">>> LAN subnet: $LAN"

# ── 1. firewall: default deny, only what the system needs ──
ufw --force reset >/dev/null
ufw default deny incoming
ufw default allow outgoing
ufw allow in on tailscale0 to any port 22   proto tcp comment 'SSH via Tailscale'
ufw allow in on tailscale0 to any port 1880 proto tcp comment 'Node-RED via Tailscale'
ufw allow in on tailscale0 to any port 8883 proto tcp comment 'MQTT mTLS via Tailscale'
ufw allow from "$LAN" to any port 8883 proto tcp comment 'MQTT mTLS from ESP32 LAN'
ufw allow from "$LAN" to any port 1880 proto tcp comment 'Dashboard on clinic LAN'
ufw allow from "$LAN" to any port 22   proto tcp comment 'SSH on LAN'
ufw allow from "$LAN" to any port 7070 proto tcp comment 'AnyDesk LAN only'
ufw allow 41641/udp comment 'Tailscale direct connections'
systemctl stop grp3-ufw-rollback.timer 2>/dev/null || true
systemd-run --quiet --unit=grp3-ufw-rollback --on-active=10min /usr/sbin/ufw --force disable
ufw --force enable

# ── 2. services nobody uses ──
systemctl disable --now rpcbind.service rpcbind.socket 2>/dev/null || true

# ── 3. OpenSSH: keys only (Tailscale SSH is separate and unaffected) ──
cat > /etc/ssh/sshd_config.d/99-grp3-hardening.conf <<'SSH'
# Stage 10 (M5)
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
MaxAuthTries 3
LoginGraceTime 30
X11Forwarding no
SSH
sshd -t
systemctl reload ssh

# ── 4. fail2ban: ban an IP for 1 h after 5 failed SSH logins in 10 min ──
cat > /etc/fail2ban/jail.d/grp3.local <<'F2B'
[DEFAULT]
backend  = systemd
bantime  = 1h
findtime = 10m
maxretry = 5
[sshd]
enabled = true
# key-only SSH rejects with "Connection closed by authenticating user ... [preauth]", which only aggressive mode counts
mode    = aggressive
F2B
printf '[Definition]\nlogtarget = SYSTEMD-JOURNAL\n' > /etc/fail2ban/fail2ban.local
systemctl enable -q fail2ban; systemctl restart fail2ban

# ── 5. Mosquitto log also to the journal (logshipper reads the journal; survives log rotation) ──
sed -i "/^log_dest stdout$/d" /etc/mosquitto/conf.d/stage9-mtls.conf   # stdout is block-buffered under systemd
grep -q "^log_dest syslog" /etc/mosquitto/conf.d/stage9-mtls.conf || echo "log_dest syslog" >> /etc/mosquitto/conf.d/stage9-mtls.conf
systemctl restart mosquitto

# ── 6. bridge + logshipper: own system users, own certificates, no shell, read-only system ──
for u in bridge logshipper; do id "$u" >/dev/null 2>&1 || useradd -r -M -d /nonexistent -s /usr/sbin/nologin "$u"; done
usermod -aG adm,systemd-journal logshipper
install -d -m 755 /opt/grp3 /etc/grp3
install -d -m 750 -o root -g root /etc/grp3/pki
install -m 644 /home/pi/bridge.py /home/pi/logshipper.py /opt/grp3/
install -m 644 /home/pi/pki/ca.crt /etc/grp3/pki/
for u in bridge logshipper; do
  install -m 444 -o "$u" /home/pi/pki/$u.crt /etc/grp3/pki/
  install -m 400 -o "$u" /home/pi/pki/$u.key /etc/grp3/pki/
done
chmod 755 /etc/grp3/pki      # files inside are still owner-only for the keys

COMMON='NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true
ProtectKernelModules=true
ProtectControlGroups=true
RestrictSUIDSGID=true
LockPersonality=true
CapabilityBoundingSet=
Restart=on-failure
RestartSec=5'
cat > /etc/systemd/system/bridge.service <<UNIT
[Unit]
Description=grp3 MQTT -> Mobius bridge (mTLS identity: bridge)
After=network-online.target mosquitto.service
Wants=network-online.target
[Service]
User=bridge
Environment=PKI_DIR=/etc/grp3/pki
Environment=MOBIUS_CSE=https://mobius.grp3.lab:7579/Mobius
ExecStart=/usr/bin/python3 -u /opt/grp3/bridge.py
$COMMON
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/logshipper.service <<UNIT
[Unit]
Description=grp3 gateway security log shipper -> secmon/gateway/alerts (mTLS identity: logshipper)
After=network-online.target mosquitto.service
Wants=network-online.target
[Service]
User=logshipper
ExecStart=/usr/bin/python3 -u /opt/grp3/logshipper.py --cafile /etc/grp3/pki/ca.crt --cert /etc/grp3/pki/logshipper.crt --key /etc/grp3/pki/logshipper.key
$COMMON
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q --now bridge logshipper
sleep 3

echo; echo "================ RESULT ================"
ufw status verbose
echo; fail2ban-client status sshd | sed -n 1,4p
echo; systemctl is-active ssh mosquitto nodered bridge logshipper fail2ban | paste -sd' ' | sed 's/^/ssh mosquitto nodered bridge logshipper fail2ban: /'
ps -o user=,comm= -C python3
echo
echo ">>> Firewall turns itself OFF in 10 minutes unless you run:  sudo bash $0 --confirm"
