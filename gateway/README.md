# Edge gateway (Raspberry Pi 4)

- `mosquitto/` — broker config + ACL (NO keys/certs committed)
- `make_pki.sh` — generates EC P-256 CA, broker cert, client certs, and `ca.crl` outside the repo (`~/grp3-pki`)
- `bridge.py` — forwards MQTT telemetry to Mobius over HTTPS and checks the server certificate (`mobius.grp3.lab` must be in `/etc/hosts`)
- `mobius/` — Stage 11: access policy script (`mobius-acp.js`) and the MySQL user and 90-day clean-up scripts (`01`–`05`)
- `dashboard.json` — Node-RED flow (`node-red-dashboard` 3.x): Smart Fridge Monitor + Security Ops (SOC) tabs (mTLS `8883` + RBAC)
- `nodered_auth.js` — Stage 10 (`M6`) Login UI (`/ui/login`), 3-role RBAC (`admin`, `soc_operator`, `clinic_viewer`), authenticated Socket.IO, CSRF protection, brute-force lockout, and SHA-256 hash-chained `audit.jsonl`
- `manage_users.js` — CLI to create/list/disable users (`scrypt` + `bcrypt`, hidden password prompt) and verify `audit.jsonl` integrity
- `settings.example.js` & `nodered_users.example.json` — git-safe templates (keep real `auth-users.json` and `audit.jsonl` out of Git)
- `logshipper.py` — Stage 12 Layer 2 log shipper (systemd journal for Mosquitto, SSH, fail2ban, UFW) with connecting-IP extraction -> `secmon/gateway/alerts`
- `updater/` — Stage 9 (`M4`) ECDSA-signed config updater with anti-rollback and SHA-256 hash-chained config audit log
- `pi-setup/` — Pi setup scripts (`10b_harden.sh`, `10e_nodered_login.sh`, etc.)

Baseline first (port 1883, no auth) to measure, then harden to MQTTS 8883 + per-topic ACL + RBAC.

## Dashboard setup & RBAC (`M6` / IAAA)

On the Pi, `sudo bash gateway/pi-setup/10e_nodered_login.sh` installs `nodered_auth.js`, `manage_users.js`, and `dashboard.json` with automatic backups (`--undo` restores). For manual setup:

1. Ensure `file` context storage is enabled in `~/.node-red/settings.js` (see `gateway/settings.example.js`) so the SOC event log (90 days) and 24 h fridge log survive restarts:
   ```js
   contextStorage: {
       default: { module: "memory" },
       file:    { module: "localfilesystem" }
   },
   ```
2. Provision least-privilege operator accounts (passwords are prompted hidden, never passed on the command line or committed to Git):
   ```bash
   node gateway/manage_users.js add ~/.node-red/auth-users.json admin admin
   node gateway/manage_users.js add ~/.node-red/auth-users.json soc soc_operator
   node gateway/manage_users.js add ~/.node-red/auth-users.json clinic clinic_viewer
   ```
3. Restart Node-RED (`sudo systemctl restart nodered`).
   - Browser visits to `/ui` redirect to the dark-mode **Operator Sign In** page (`/ui/login`).
   - Unauthenticated API / `curl` requests to `/ui` or `/ui/api/me` return **`401 Unauthorized`**.
   - **RBAC roles:**
     - `admin` — full Node-RED editor (`*`), SOC commands (`breach`/`clear`), alert `ACK`, CSV export, audit-chain verification.
     - `soc_operator` — read-only editor (`read`), SOC commands, alert `ACK`, CSV export, audit-chain verification.
     - `clinic_viewer` — Smart Fridge Monitor read-only; server-side blocked from editor, `breach`/`clear`, `ACK`, SOC export, and audit endpoints (attempts logged as `R4` RBAC denials).
   - Verify tamper-evident audit chain anytime: `node gateway/manage_users.js verify-audit ~/.node-red/audit.jsonl` (or click **Verify Chain** in the SOC tab).

Alert thresholds live in the **Alert Config (BENCH_TIMING)** function node. Keep its
`BENCH_TIMING` equal to the firmware's `#define BENCH_TIMING` in `firmware/node1_fridge/node1_fridge.ino`.

## SOC detection & audit rules (Stage 10 / Stage 12 · `M6`, `M10`)

| Rule | Layer | Fires on | Time to alert |
|---|---|---|---|
| **R1** Device integrity | 1 — Device | `seq` replay/gap, implausible or `fake` reading, malformed/retained telemetry, LWT, watchdog STALE 15 s / OFFLINE 30 s | on the message; watchdog 15–30 s |
| **R2** Gateway auth / ACL / SSH | 2 — Gateway | any message on `secmon/#` (from `logshipper.py` with extracted `ip`, incl. Mosquitto connects/reloads, ACL/TLS fails, SSH/fail2ban, UFW changes); extra CRITICAL when 3 non-INFO alerts arrive within 60 s | on the message |
| **R3** Statistical anomaly | 1 — Device | > 6 messages from one sensor in a 10 s window (baseline ~2); temperature more than 3 σ from the mean of the last 10 readings (σ floor 0.2 °C) | on the message |
| **R4** Auth / RBAC / Config Audit | Application (IAAA) | dashboard & editor logins/failures/lockouts (with connecting IP), unauthenticated 401/Socket.IO rejections, RBAC denials, `flows.set` config deploys, startup threshold snapshot, attributed `breach`/`clear`/`ACK` actions (hash-chained to `audit.jsonl`) | immediate (< 1 s) |

Trigger each rule for evidence (run on the Pi while the broker still accepts 1883; afterwards
add the 8883 TLS options). Test telemetry is also forwarded by `bridge.py` to Mobius.

```bash
# R2 - three alerts within 60 s also fire the burst alert
for i in 1 2 3; do mosquitto_pub -h localhost -t secmon/gateway/alerts \
  -m '{"layer":"gateway","rule":"ssh_failed_login","severity":"HIGH","ip":"192.168.0.99","msg":"Failed password for root (test)"}'; done

# R3 message flood - 8 messages in about 2 s
for i in $(seq 1 8); do mosquitto_pub -h localhost -t campus/sensor01/telemetry \
  -m "{\"device\":\"sensor01\",\"seq\":$((9000+i)),\"temp\":5.0,\"door\":\"closed\",\"door_open_s\":0,\"alarm\":\"NONE\"}"; sleep 0.25; done
```
