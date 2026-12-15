#!/usr/bin/env bash
# Stage 10 (M6) upgrade: Node-RED login page + 3 roles (gateway/nodered_auth.js) and the RBAC dashboard flow.
#   sudo bash 10e_nodered_login.sh          install (asks you to set 3 passwords, hidden)
#   sudo bash 10e_nodered_login.sh --undo   restore settings.js + flows.json from the backups and restart
# Needs in /home/pi: nodered_auth.js, manage_users.js, dashboard.json (copied from the repo's gateway/).
# Replaces the Stage 10 browser pop-up (httpNodeAuth) with /ui/login; the old block is kept but overridden.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
ND=/home/pi/.node-red; SRC=/home/pi
S=$ND/settings.js; F=$ND/flows.json
asp(){ sudo -u pi "$@"; }

if [ "${1:-}" = "--undo" ]; then
  [ -f $S.bak-login ] && cp $S.bak-login $S && chown pi:pi $S && chmod 600 $S && echo "settings.js restored"
  [ -f $F.bak-login ] && cp $F.bak-login $F && chown pi:pi $F && echo "flows.json restored"
  systemctl restart nodered; sleep 8; systemctl is-active nodered; exit 0
fi

for f in nodered_auth.js manage_users.js dashboard.json; do [ -f $SRC/$f ] || { echo "missing $SRC/$f"; exit 1; }; done
python3 -c "import json;d=json.load(open('$SRC/dashboard.json'));b=[n for n in d if n['type']=='mqtt-broker'][0];assert b['port'] in ('8883',8883) and b['usetls'],'broker is not 8883 TLS'" \
  || { echo "dashboard.json is not set for 8883 mTLS — stop"; exit 1; }

echo ">>> 1. backups"
[ -f $S.bak-login ] || cp $S $S.bak-login
[ -f $F.bak-login ] || cp $F $F.bak-login
ls -l $S.bak-login $F.bak-login

echo ">>> 2. install the auth module"
install -o pi -g pi -m 644 $SRC/nodered_auth.js $SRC/manage_users.js $ND/

echo ">>> 3. users (passwords: hidden, >= 10 chars, not reused)"
U=$ND/auth-users.json
for pair in admin:admin soc:soc_operator clinic:clinic_viewer; do
  name=${pair%%:*}; role=${pair#*:}
  if [ -f $U ] && grep -q "\"username\": \"$name\"" $U; then echo "  keep $name"; continue; fi
  echo "  -- $name ($role)"
  until (cd $ND && asp node manage_users.js add $U $name $role); do echo "  try again"; done
done
chmod 600 $U; chown pi:pi $U
asp node $ND/manage_users.js list $U

echo ">>> 4. settings.js: add the login block at the end (overrides the Stage 10 adminAuth / httpNodeAuth)"
if ! grep -q ">>> grp3 login" $S; then cat >> $S <<'JS'

// >>> grp3 login (M6) — written by 10e_nodered_login.sh; undo: sudo bash 10e_nodered_login.sh --undo
{
    const auth = require("./nodered_auth").createAuthSystem({
        userDir: __dirname,
        usersFile: require("path").join(__dirname, "auth-users.json"),
        auditFile: require("path").join(__dirname, "audit.jsonl"),
        idleTimeoutMs: 30 * 60 * 1000, maxAttempts: 5, failWindowMs: 5 * 60 * 1000, lockoutMs: 60 * 1000
    });
    const s = module.exports;
    s.adminAuth = auth.adminAuth;                 // editor: admin = full, soc = read-only, clinic = no access
    delete s.httpNodeAuth;                        // replaced by the /ui/login page
    s.ui = Object.assign({}, s.ui, { path: "ui", middleware: auth.uiMiddleware, ioMiddleware: auth.ioMiddleware });
    s.functionGlobalContext = Object.assign({}, s.functionGlobalContext, { secAuth: auth.publicApi });
    s.contextStorage = s.contextStorage || { default: { module: "memory" }, file: { module: "localfilesystem" } };
    s.logging = Object.assign({}, s.logging, { auditBridge: auth.auditLogHandler });
}
// <<< grp3 login
JS
fi
asp node -e "const s=require('$S'); if(!s.ui||!s.ui.middleware||s.httpNodeAuth||!s.adminAuth.authenticate) process.exit(1); console.log('settings.js loads OK, login active')"

echo ">>> 5. deploy the RBAC dashboard flow (8883 mTLS broker)"
systemctl stop nodered
install -o pi -g pi -m 644 $SRC/dashboard.json $F
systemctl start nodered
for i in $(seq 1 30); do curl -s -o /dev/null http://127.0.0.1:1880/ui/login && break; sleep 1; done
systemctl is-active nodered

echo ">>> 6. checks (expected: 302 to /ui/login, 200, 401, 401)"
printf "  /ui/ (no login)        -> %s\n" "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Accept: text/html' http://127.0.0.1:1880/ui/)"
printf "  /ui/login              -> %s\n" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:1880/ui/login)"
printf "  /ui/api/me (no login)  -> %s\n" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:1880/ui/api/me)"
printf "  /flows editor API      -> %s\n" "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:1880/flows)"
journalctl -u nodered --since "-60 sec" -o cat --no-pager | grep -E "Connected to broker|Error|error" | tail -5
