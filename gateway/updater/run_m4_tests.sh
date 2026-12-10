#!/usr/bin/env bash
# Stage 9 evidence 65_ (M4): run the signed-update tests in a throw-away folder.
#   bash gateway/updater/run_m4_tests.sh            (needs ~/grp3-pki/signing/fw_sign.key — run on the laptop)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
W="$HOME/grp3-pki/m4-test"; rm -rf "$W"; mkdir -p "$W"; cd "$W"
cp "$HERE/updater.py" . && cp "$HERE/config_v3.example.json" config_v3.json
sed 's/"version": 3/"version": 2/; s/"temp_high_c": 8.0/"temp_high_c": 30.0/' config_v3.json > config_v2.json
bash "$HERE/sign_config.sh" config_v3.json >/dev/null && bash "$HERE/sign_config.sh" config_v2.json >/dev/null
cp "$HOME/grp3-pki/signing/fw_sign.pub" .
sed 's/"temp_high_c": 8.0/"temp_high_c": 80.0/' config_v3.json > config_v3_tampered.json
cp config_v3.json.sig config_v3_tampered.json.sig
openssl ecparam -name prime256v1 -genkey -noout -out attacker.key 2>/dev/null
cp config_v3.json config_v3_attacker.json
openssl dgst -sha256 -sign attacker.key -out config_v3_attacker.json.sig config_v3_attacker.json
# first interpreter that actually runs (Windows has a fake "python3" Store alias)
for PY in python3 python; do "$PY" -c "" 2>/dev/null && break; done
run() { echo; echo "\$ python updater.py $1"; "$PY" updater.py "$1" --pubkey fw_sign.pub --state state.json; echo "(exit $?)"; }

echo "== Stage 9 / M4 signed config update + anti-rollback — $(date '+%Y-%m-%d %H:%M') =="
echo; echo "--- 65b NEGATIVE tampered file (temp_high_c 8.0 -> 80.0), original v3 signature kept"
diff config_v3.json config_v3_tampered.json; run config_v3_tampered.json
echo; echo "--- 65e NEGATIVE signed with an attacker's own key, not fw_sign.key"; run config_v3_attacker.json
echo; echo "--- 65a POSITIVE valid v3 signed with fw_sign.key";                    run config_v3.json
echo; echo "--- 65c NEGATIVE genuine signed v2 (older) after v3 is installed";    run config_v2.json
echo; echo "--- 65d NEGATIVE replay the same signed v3 again";                     run config_v3.json
