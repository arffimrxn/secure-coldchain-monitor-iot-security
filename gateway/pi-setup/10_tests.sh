#!/usr/bin/env bash
# Stage 10 negative tests 73_/75_ on the Pi (no sudo).   bash 10_tests.sh
exec 2>&1
cd /home/pi/pki || exit 1
line(){ echo; echo "---------- $*"; }
echo "== Stage 10 tests on $(hostname) — $(date '+%Y-%m-%d %H:%M:%S') =="

line "73 NEGATIVE OpenSSH password login (keys only)"
ssh -o PreferredAuthentications=password,keyboard-interactive -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=0 \
    -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR pi@127.0.0.1 true; echo "(exit $?)"

line "73b root login over OpenSSH"
ssh -o BatchMode=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR root@127.0.0.1 true; echo "(exit $?)"

sleep 3   # let the journal and logshipper catch up
line "73c logshipper turned the failed logins into Layer 2 alerts (secmon/gateway/alerts)"
journalctl -u logshipper --since "-30 sec" -o cat --no-pager | grep -o '"rule":"[a-z_]*","severity":"[A-Z]*","msg":"[^"]\{0,90\}' | tail -3

line "75 NEGATIVE Node-RED without login (expect 401)"
for u in /flows /settings /ui/; do printf '  GET %-10s -> %s\n' "$u" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:1880$u)"; done
line "75b wrong dashboard password (expect 401)"
printf '  GET /ui/ as clinic:wrong -> %s\n' "$(curl -s -o /dev/null -w '%{http_code}' -u clinic:not-the-password http://127.0.0.1:1880/ui/)"
line "75c wrong editor password (expect 403)"
printf '  POST /auth/token admin:wrong -> %s\n' "$(curl -s -o /dev/null -w '%{http_code}' -d 'client_id=node-red-admin&grant_type=password&scope=*&username=admin&password=not-the-password' http://127.0.0.1:1880/auth/token)"

line "Services and their users"
for s in mosquitto nodered bridge logshipper fail2ban; do printf '  %-11s %-8s user=%s\n' $s "$(systemctl is-active $s)" "$(systemctl show -p User --value $s)"; done
line "Listening TCP ports"
ss -tln | awk 'NR>1 {print "  "$4}' | sort -u
