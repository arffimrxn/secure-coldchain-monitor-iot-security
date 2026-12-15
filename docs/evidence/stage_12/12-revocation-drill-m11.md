# Stage 12 — Device Revocation Drill (`M11`)

**Goal:** Rehearse the incident playbook for a **stolen device key**: detect the misuse, revoke the certificate so the
broker rejects it, keep the other node running, and bring the real device back with a new identity.

**Date:** 15 Dec 2026 · **Broker:** Mosquitto 2.0.21, mTLS `8883`, `crlfile` (Stage 9) · **CA:** offline on the laptop (`~/grp3-pki`)
· Playbook: [`security/incident-playbook.md`](../../../security/incident-playbook.md)

**Scenario:** Node 2 (`sensor02`, power monitor) is stolen from the clinic. The attacker copies its private key and uses
it to send fake "mains OFF" readings (false power-cut alarms) and to flood the broker.

---

## 1. Timeline

| Time | Phase | What happened | Evidence |
| :--- | :--- | :--- | :--- |
| 23:07:53 | **Attack** | Copy of `sensor02` key (serial `1002`) sends 8 forged `mains: off` messages in ~2 s — **all accepted** (valid certificate, ACL allows its own topic) | [`92a_drill_before_attack.txt`](92a_drill_before_attack.txt) |
| 23:07:55 | **Detect** | SOC rule **R3 statistical anomaly (message flood)** fires for the `sensor02` identity — **2 s after the attack started**; the power tab shows a power cut the clinic did not have | `92_soc_detect_flood.png` (R3 = 1, last 23:07:55) |
| 23:08:04 | **Contain** | Serial `1002` revoked on the CA (`reason keyCompromise`), new CRL issued — `bash gateway/revoke_cert.sh sensor02` | [`92b_revoke_on_ca.txt`](92b_revoke_on_ca.txt) |
| 23:08:04 | **Recover** | New key + certificate for the real Node 2 (serial `1006`); new `esp32/sensor02_tls.h` generated for re-flashing | [`92b_revoke_on_ca.txt`](92b_revoke_on_ca.txt) |
| 23:09:55 | **Contain** | CRL copied to the Pi and loaded: `sudo bash gateway/pi-setup/12_apply_crl.sh` (Mosquitto restart ≈ 2 s) | below |
| 23:10:58 | **Verify** | Stolen key **rejected**, new key accepted, `sensor01` unaffected, rejection reported to the SOC as R2 `tls_handshake_fail` HIGH in the same second | [`92c_drill_after_revoke.txt`](92c_drill_after_revoke.txt) |

**Time from the attack to the attacker being locked out: ≈ 3 min** (23:07:53 → 23:10:58), most of it copying files and typing the sudo password.

---

## 2. Tests

| # | Test | Type | Expected | Result |
| :--- | :--- | :--- | :--- | :--- |
| 92a | Stolen `sensor02` key **before** revocation | Before | Accepted (shows the risk) | ✅ 8/8 forged messages accepted |
| 92b | Misuse detected | Positive (`M10` R3a) | Alert < 60 s | ✅ R3 at 23:07:55 (2 s); R2 `tls_handshake_fail` CRITICAL at 23:10:58 / 23:11:14 for the revoked key — `92_soc_detect_flood.png` |
| 92g | Re-running the after test reused `seq 8002` for `sensor01` | Positive (`M10` R1) | Replay flagged | ✅ `Replay or duplicate seq detected (8002 <= 8002)` WARN at 23:11:14 |
| 92c | Stolen key **after** revocation | Negative (`M11`) | Rejected at the TLS handshake | ✅ `Error: The connection was lost.`; broker `certificate verify failed`; `openssl verify -crl_check` → **`certificate revoked`** |
| 92d | Replacement `sensor02` key (serial `1006`) | Positive (Recover) | Accepted | ✅ connected as `u'sensor02'`, published |
| 92e | `sensor01` during and after the drill | Positive | Unaffected | ✅ connected and published before and after |
| 92f | Rejection reaches the SOC | Positive (`M10` R2) | Layer 2 alert | ✅ `logshipper` → `tls_handshake_fail` HIGH on `secmon/gateway/alerts` |

---

## 3. How it works

- The CA key never leaves the laptop. `revoke_cert.sh` runs `openssl ca -revoke … -crl_reason keyCompromise`, moves the old
  key/cert to `certs/revoked/`, re-runs `make_pki.sh` (issues only what is missing → new `sensor02`) and regenerates `ca.crl`.
- Mosquitto checks every client certificate against `crlfile /etc/mosquitto/certs/ca.crl` during the handshake, so a
  revoked identity cannot even reach MQTT — the ACL and the dashboard never see it.
- Only the public CRL and the new device certificate go to the Pi. The CRL is valid for 30 days (`nextUpdate` 14 Jan 2027):
  re-run `revoke_cert.sh`'s CRL step (or `make_pki.sh`) and `12_apply_crl.sh` before then.

---

## 4. 📸 Screenshot

`92_soc_detect_flood.png` — SOC tab after the drill: detection rules **R1 = 38** (last 23:11:45, watchdog after the
test clients stopped), **R2 = 25** (last 23:11:14, `tls_handshake_fail` from the revoked key), **R3 = 1** (23:07:55, the
attacker's flood); the feed shows the R2 rejection and the R1 replay of `seq 8002`.

![SOC after the revocation drill](92_soc_detect_flood.png)

---

## 5. Limitations

- The real Node 2 ESP32 must be flashed with the **new** `sensor02_tls.h`; the old key it would have used is revoked.
- The drill used test clients on the Pi; the ESP32s were not yet on mTLS.
- Mosquitto must be restarted to load a new CRL, which drops every client for ~2 s (the ESP32s and the dashboard reconnect by themselves).
- Revocation is manual (≈ 3 min). Detection is automatic, but nothing revokes a key automatically — a person decides.
