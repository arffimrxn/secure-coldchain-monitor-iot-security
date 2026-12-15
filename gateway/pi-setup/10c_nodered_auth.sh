#!/usr/bin/env bash
# Stage 10 step C (M6 RBAC): Node-RED logins.
#   admin  -> flow editor (full rights)      clinic -> dashboard /ui only (cannot open the editor)
# Passwords are typed here (not shown, not stored); settings.js only gets bcrypt hashes.
# credentialSecret is a random 32-byte key that encrypts flows_cred.json.
#   sudo bash 10c_nodered_auth.sh          set / change
#   sudo bash 10c_nodered_auth.sh --undo   restore the settings.js backup made by the last run
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
S=/home/pi/.node-red/settings.js
BCRYPT=/usr/local/lib/node_modules/node-red/node_modules/bcryptjs

if [ "${1:-}" = "--undo" ]; then
  cp /home/pi/.node-red/settings.js.bak-stage10 $S && chown pi:pi $S && systemctl restart nodered && echo "restored"; exit 0
fi

ask() {  # ask <label> -> sets PW
  local a b
  while true; do
    read -rsp "  $1 password (min 12 chars): " a; echo
    read -rsp "  repeat: " b; echo
    if [ "$a" != "$b" ]; then echo "  not the same, again"; continue; fi
    if [ ${#a} -lt 12 ]; then echo "  too short, again"; continue; fi
    case "${a,,}" in *passw0rd*|*password*|*12345678*|*admin*) echo "  too easy to guess, again"; continue;; esac
    PW=$a; return
  done
}
hash() { printf '%s' "$1" | node -e "const b=require('$BCRYPT');let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(b.hashSync(s,10)))"; }

echo ">>> Node-RED editor user: admin"; ask admin; HA=$(hash "$PW")
echo ">>> Dashboard user: clinic";     ask clinic; HC=$(hash "$PW")
unset PW
SECRET=$(openssl rand -hex 32)

cp $S /home/pi/.node-red/settings.js.bak-stage10
# drop an older grp3 block, then insert ours right after "module.exports = {"
sed -i '/\/\/ >>> grp3 stage10/,/\/\/ <<< grp3 stage10/d' $S
BLOCK="    // >>> grp3 stage10 (M6) — written by 10c_nodered_auth.sh, hashes only
    credentialSecret: \"$SECRET\",
    adminAuth: { type: \"credentials\", users: [ { username: \"admin\", password: \"$HA\", permissions: \"*\" } ] },
    httpNodeAuth: { user: \"clinic\", pass: \"$HC\" },
    // <<< grp3 stage10"
awk -v block="$BLOCK" '{print} /^module\.exports *= *\{/ && !done {print block; done=1}' $S > $S.new
node -e "require('$S.new')" && mv $S.new $S
chown pi:pi $S; chmod 600 $S
systemctl restart nodered
sleep 6
echo; echo ">>> check (expect 401 = login required):"
printf '  editor  /flows : '; curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:1880/flows
printf '  dashboard /ui  : '; curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:1880/ui/
echo ">>> done. Editor: http://100.71.50.103:1880 (admin)   Dashboard: http://100.71.50.103:1880/ui (clinic)"
