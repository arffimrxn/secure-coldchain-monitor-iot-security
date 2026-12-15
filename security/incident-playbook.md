# Incident response playbook

Scope: Secure Cold-Chain Vaccine-Fridge Monitor — ESP32 nodes, Raspberry Pi gateway (Mosquitto mTLS, Node-RED),
Mobius backend. Rehearsed: **compromised device key** (15 Dec 2026, [`M11` drill](../docs/evidence/stage_12/12-revocation-drill-m11.md)).

## 1. Detect

Watch the **Security Ops (SOC)** tab (`http://<pi>:1880/ui`, user `clinic`). Rules (≥ 3, 2 layers, < 60 s — `M10`):

| Rule | Layer | Fires on |
| :--- | :--- | :--- |
| R1 Device integrity | Device | seq replay/gap, implausible or fake temperature, malformed or retained telemetry, node STALE (15 s) / OFFLINE (30 s) |
| R2 Gateway | Gateway (`logshipper` → `secmon/gateway/alerts`) | TLS handshake failure / rejected or revoked certificate, ACL denial, failed SSH login, fail2ban ban; burst of 3 in 60 s |
| R3 Statistical | Device | > 6 messages from one sensor in 10 s; temperature jump > 3σ from the last 10 readings |

## 2. Triage

1. Which identity? (`sensor01`, `sensor02`, `dashboard`, `bridge`, `logshipper` — the MQTT username is the certificate CN.)
2. Is the real device still there and behaving normally? Check it physically / its Serial Monitor.
3. Decide:
   - **Key misused or device lost/stolen** → Contain (revoke).
   - Repeated TLS/SSH failures from one IP → fail2ban bans SSH automatically; for MQTT check the source IP in the broker log.
   - Sensor fault (R1 implausible value, STALE) → maintenance, not a security incident.

## 3. Contain — revoke a device certificate

On the **laptop that holds the CA** (`~/grp3-pki`, never on the Pi):

```bash
bash gateway/revoke_cert.sh sensor02          # revoke (keyCompromise) + issue a replacement + new ca.crl
scp ~/grp3-pki/pi/ca.crl pi@<pi>:pki/
```

On the Pi:

```bash
sudo bash ~/12_apply_crl.sh                   # loads the CRL into Mosquitto (~2 s restart)
bash ~/12_drill.sh after                      # optional check: old key rejected, others OK
```

The revoked key is rejected at the TLS handshake; other devices keep working (they reconnect after the restart).
If a gateway service is compromised instead (`dashboard`, `bridge`, `logshipper`), revoke that name the same way and
install its new certificate (`/etc/grp3/pki` for the services, `~/pki` for Node-RED).

## 4. Recover

1. New key/cert for the device was issued by `revoke_cert.sh` (`~/grp3-pki/esp32/<name>_tls.h`).
2. Flash the real device with the new block in its git-ignored `secrets.h`; confirm it is **ONLINE** on the dashboard.
3. Check Mobius/telemetry for forged readings in the attack window and mark or delete them.
4. Refresh the CRL before `nextUpdate` (30 days).

## 5. Lessons learned (from the drill)

- Detection was automatic (R3 flood) but revocation is manual: ≈ 3 min from alert to lockout.
- A **valid** stolen certificate passes TLS and the ACL — only revocation stops it. Keep the CA offline and keys in `secrets.h` only.
- Mosquitto must restart to reload the CRL; plan for a 2 s reconnect of all clients.
- The broker log only says `certificate verify failed`; use `openssl verify -crl_check` to confirm the reason is revocation.
