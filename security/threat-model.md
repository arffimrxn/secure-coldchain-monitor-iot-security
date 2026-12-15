# Threat model — STRIDE + MTSFB (`M9`)

**System:** Secure Cold-Chain Vaccine-Fridge Monitor (grp3) · **Version:** 15 Dec 2026 (after Stages 9, 10, 12)
· Each threat maps to a control (`M1`–`M12`, `SR-13/14`) and to evidence in `docs/evidence/`.
Status: **Mitigated** = control tested with a negative test · **Partial** = control in place, a gap is known ·
**Open** = control not built yet (Stage 11).

---

## 1. Data-flow diagram and trust boundaries

```
  ┌─────────────── TB1: clinic fridge (physical) ───────────────┐
  │  Node 1 sensor01: DS18B20, reed switch, buzzer, LED         │
  │  Node 2 sensor02: 5 V mains divider, buzzer                 │
  └──────────────┬──────────────────────────────────────────────┘
                 │ MQTT over mTLS :8883 (X.509 per device, CN = username)      ◄── TB2: Wi-Fi LAN
  ┌──────────────▼──── TB3: edge gateway (Raspberry Pi 4) ──────────────────────────────────┐
  │  Mosquitto 2.0.21 (mTLS, CRL, per-topic ACL, default deny)                              │
  │   ├─► Node-RED (dashboard identity) ── /ui clinic + SOC tabs, /admin editor (RBAC)      │
  │   ├─► bridge.py (bridge identity) ─────────────────────────────┐                        │
  │   └─◄ logshipper.py (journal: mosquitto, ssh, fail2ban → secmon/gateway/alerts)         │
  │  ufw default deny · fail2ban · SSH keys only · Tailscale (remote admin)                 │
  └─────────────────────────────────────────────────────────────────┼───────────────────────┘
                                         HTTP oneM2M :7579 (Stage 11 → HTTPS, ACP)   ◄── TB4: LAN to server
  ┌─────────────────── TB5: backend server (Windows PC) ────────────▼───────────────────────┐
  │  Mobius 3.0.1 IN-CSE  ──►  MySQL 8.4 (telemetry contentInstances, retention ≤ 90 days)  │
  └─────────────────────────────────────────────────────────────────────────────────────────┘
  Users: clinic staff (browser → Node-RED /ui) · security operator (SOC tab, SSH over Tailscale)
  Offline root of trust: CA key + firmware/config signing key on the laptop (~/grp3-pki), never on the Pi
```

Architecture diagram: [`docs/evidence/stage_0/00-architecture.png`](../docs/evidence/stage_0/00-architecture.png).

---

## 2. STRIDE threats and risk register

Risk = Likelihood × Impact (1–5 each). **Before** = Stage 6/7 baseline (anonymous MQTT on 1883, open Pi, open Mobius).
MTSFB IoT SSP impact type: **T-Sec** security, **T-Saf** safety (vaccines spoil / patients get bad vaccine), **T-P** privacy.

| # | Element | STRIDE | Threat | MTSFB | Before (L×I) | Control | After (L×I) | Status | Evidence |
| :--- | :--- | :---: | :--- | :---: | :---: | :--- | :---: | :--- | :--- |
| T1 | Device → broker | **S** | Fake device publishes as `sensor01` (e.g. `temp: -99`, or "normal" to hide a warm fridge) | T-Saf | 5×5 = **25** | `M1` X.509 per device, `M2` mTLS required, 1883 closed | 1×5 = 5 | Mitigated | [`36_spoofed_publish.png`](../docs/evidence/stage_6/36_spoofed_publish.png) before → [`63_64_mtls_acl_tests.txt`](../docs/evidence/stage_9/63_64_mtls_acl_tests.txt) 63a–c after |
| T2 | Device key | **S** | Stolen node: its valid key is copied and used to send forged power-cut / flood | T-Saf | 3×5 = **15** | `M11` CRL revocation + replacement cert; `M10` R3 detects the flood | 3×2 = 6 | Mitigated | [`12-revocation-drill-m11.md`](../docs/evidence/stage_12/12-revocation-drill-m11.md) (92a–92f) |
| T3 | Device → broker | **S** | One registered device publishes on another device's topic (`sensor02` → `campus/sensor01/…`) | T-Saf | 4×5 = **20** | `M3` per-identity ACL (`user sensor01` → only `campus/sensor01/…`), everything else denied | 1×5 = 5 | Mitigated | `63_64_mtls_acl_tests.txt` 64, 64b, 64c |
| T4 | Wi-Fi link | **I** | Eavesdropping MQTT reveals fridge state, door/power events and device IDs | T-Sec | 5×3 = **15** | `M2` TLS 1.3 on 8883 | 1×3 = 3 | Mitigated | [`33_plaintext_mqtt.pcapng`](../docs/evidence/stage_6/33_plaintext_mqtt.pcapng) before → [`62_tls_8883_analysis.txt`](../docs/evidence/stage_9/62_tls_8883_analysis.txt) (0 readable MQTT) |
| T5 | Wi-Fi link | **T** | Man-in-the-middle changes readings or commands in transit | T-Saf | 3×5 = **15** | `M2` mTLS: client checks broker cert (`gw.grp3.lab`), broker checks client cert | 1×5 = 5 | Mitigated | `62_tls_8883_analysis.txt`, 63c (foreign CA rejected) |
| T6 | Command path | **T / E** | Forged `clear` / buzzer command silences Node 1's alarm, or a device reads everyone's traffic | T-Saf | 4×5 = **20** | `M3` only the `dashboard` identity may write a `cmd` topic; devices read only their own topics | 1×5 = 5 | Mitigated | [`93_acl_threat_checks.txt`](../docs/evidence/stage_12/93_acl_threat_checks.txt) |
| T7 | Telemetry | **T** | Replay of an old, "good" reading to hide a warm fridge; retained-message replay | T-Saf | 3×4 = **12** | `seq` counter + `M10` R1 replay/gap/retained checks | 2×3 = 6 | Mitigated (detect) | [`91_soc_2layers_3alerts.png`](../docs/evidence/stage_12/91_soc_2layers_3alerts.png), [`92_soc_detect_flood.png`](../docs/evidence/stage_12/92_soc_detect_flood.png) (`8002 <= 8002`) |
| T8 | Broker | **D** | Message flood from a device or client overloads the broker / dashboard | T-Saf | 3×3 = **9** | `M10` R3a flood rule (> 6 msgs / 10 s); only certified clients can connect | 2×3 = 6 | Partial — detected, no broker rate limit | `92_soc_detect_flood.png` (R3 in 2 s) |
| T9 | Device power / Wi-Fi | **D** | Node unplugged, mains cut or Wi-Fi jammed to suppress alerts | T-Saf | 4×5 = **20** | `SR-13/14` local buzzer works offline; LWT; `M10` R1 watchdog STALE 15 s / OFFLINE 30 s | 2×4 = 8 | Mitigated (detect + local alarm) | [`05-node2-power.md`](../docs/evidence/stage_5/05-node2-power.md), [`35_lwt_offline.png`](../docs/evidence/stage_6/35_lwt_offline.png), `92_soc_detect_flood.png` |
| T10 | Config / firmware update | **T** | Malicious or older (vulnerable) config pushed to a device | T-Saf | 3×5 = **15** | `M4` ECDSA signature checked before parsing + version anti-rollback | 1×5 = 5 | Mitigated (Pi updater; ESP32 OTA not built) | [`65_updater_m4.txt`](../docs/evidence/stage_9/65_updater_m4.txt) 5/5 |
| T11 | Gateway SSH | **S / E** | Password brute force on the Pi's SSH | T-Sec | 4×5 = **20** | `M5` SSH keys only, no root, `fail2ban` (aggressive), journal alerts → R2 | 1×5 = 5 | Mitigated | [`73_75_negative_tests.txt`](../docs/evidence/stage_10/73_75_negative_tests.txt) 73–73c |
| T12 | Gateway services | **E / I** | Unneeded exposed services (anonymous 1883, xrdp 3389, rpcbind, 7070) give an entry point | T-Sec | 4×4 = **16** | `M5` ufw default deny, services removed, OS patched + auto-updates | 1×4 = 4 | Mitigated | [`70_nmap_pi_before.txt`](../docs/evidence/stage_10/70_nmap_pi_before.txt) → [`71_nmap_pi_after.txt`](../docs/evidence/stage_10/71_nmap_pi_after.txt); lynis 61 → 67 |
| T13 | Remote-access VPN | **E** | Tailscale's own firewall rule bypasses ufw, exposing every local port to the tailnet | T-Sec | 3×4 = **12** | `netfilter-mode=nodivert` so ufw rules apply on `tailscale0` | 1×4 = 4 | Mitigated | [`71a_finding_tailscale_bypass.txt`](../docs/evidence/stage_10/71a_finding_tailscale_bypass.txt) |
| T14 | Node-RED editor | **E / T** | Anyone on the network edits flows (deletes alert rules) or reads stored MQTT credentials | T-Saf | 5×5 = **25** | `M6` `adminAuth` (admin), encrypted credentials (`credentialSecret`) | 1×5 = 5 | Mitigated | `73_75_negative_tests.txt` 75–75c, [`75_nodered_login_editor.png`](../docs/evidence/stage_10/75_nodered_login_editor.png) |
| T15 | Node-RED dashboard | **E** | Unauthenticated user views the clinic dashboard or presses alarm/breach buttons | T-Saf | 4×4 = **16** | `M6` `httpNodeAuth` (clinic user) | 2×3 = 6 | Partial — `clinic` can still use the breach buttons (one role for /ui) | [`75_nodered_login_dashboard.png`](../docs/evidence/stage_10/75_nodered_login_dashboard.png) |
| T16 | Gateway processes | **E** | A bug in `bridge.py` / `logshipper.py` gives an attacker the `pi` account (sudo) | T-Sec | 3×4 = **12** | Own nologin users, keys in `/etc/grp3/pki`, systemd sandbox (exposure 4.7 OK) | 2×4 = 8 | Partial — Node-RED still runs as `pi` | [`72_hardening_status.txt`](../docs/evidence/stage_10/72_hardening_status.txt) |
| T17 | SOC alert channel | **T / R** | Attacker publishes fake "all clear" gateway alerts, or floods `secmon/` to hide a real attack | T-Sec | 3×4 = **12** | `M3` only `logshipper` may write `secmon/gateway/alerts`; R2 burst rule | 1×4 = 4 | Mitigated | `93_acl_threat_checks.txt` |
| T18 | Logs | **R** | Actions cannot be traced to a device or person | T-Sec | 3×3 = **9** | Cert CN = MQTT username in broker log; journald for SSH/fail2ban; SOC event log kept 90 days + CSV export | 2×2 = 4 | Mitigated (ACL denials only logged at debug level) | `92c_drill_after_revoke.txt` (`u'sensor02'`) |
| T19 | Gateway → Mobius | **S / I** | Any client reads or writes Mobius with a fake `X-M2M-Origin` (found: `Cfakehacker` → 200 OK) | T-Saf / T-P | 5×4 = **20** | `M7` oneM2M ACP default deny (`RSC 4103`) | — | **Open** (Stage 11) | [`07-gateway-mobius.md`](../docs/evidence/stage_7/07-gateway-mobius.md) F4 |
| T20 | Gateway → Mobius link | **I / T** | oneM2M HTTP on 7579 in clear text: readings readable/changeable on the LAN | T-Saf | 4×4 = **16** | `M8` HTTPS + server cert verified by `bridge.py` | — | **Open** (Stage 11) | — |
| T21 | Mobius / MySQL | **I** | Data kept forever; root DB account; personal data in records | T-P | 3×3 = **9** | `M12` no PII in payloads, ≤ 90-day purge; `M6` least-privilege DB user | — | **Open** (Stage 11) — payloads already contain no PII | — |
| T22 | Offline CA laptop | **S / E** | Theft of `ca.key` / `fw_sign.key` lets an attacker mint device certs or sign configs | T-Sec | 2×5 = **10** | Keys only on the laptop, never on the Pi or in git (`.gitignore`), USB backup | 2×5 = 10 | Partial — no HSM, key files not passphrase-protected | [`60_pki_certs.txt`](../docs/evidence/stage_9/60_pki_certs.txt) |

**22 threats** (all six STRIDE categories). **Mitigated 15 · Partial 4 · Open 3** (all three need the Mobius PC, Stage 11).
Highest remaining risk: T19 (20) and T20 (16) until Stage 11; T22 (10).

---

## 3. Attack tree — goal: **vaccines spoil without anyone being alerted**

`OR` = any child is enough · `AND` = all children needed · ✅ blocked/detected · ⚠️ partial · ❌ open

```
GOAL: fridge goes out of range (> 8 °C / door open / mains off) and no alarm reaches staff     [OR]
├── 1. Silence the alarm at the fridge                                                          [OR]
│   ├── 1.1 Send forged "clear" command to Node 1 ................ ✅ M3 ACL (T6, 93_)
│   ├── 1.2 Push a malicious config (alarm off / thresholds) ....... ✅ M4 signature + anti-rollback (T10)
│   └── 1.3 Physically disable the buzzer ........................... ⚠️ physical; remote alert still fires (R1/SR-13)
├── 2. Hide the event from the dashboard                                                         [OR]
│   ├── 2.1 Inject "normal" readings as sensor01                                               [OR]
│   │   ├── 2.1.1 Connect without a certificate / on 1883 .............. ✅ M1 + M2 (T1, 63a–c)
│   │   ├── 2.1.2 Use sensor02's certificate on sensor01's topic ....... ✅ M3 (T3, 64)
│   │   └── 2.1.3 Steal sensor01's key                               [AND]
│   │       ├── physical access to the node ............................. possible
│   │       └── use it unnoticed ........................................ ✅ R3 flood / R1 seq detect, M11 revoke (T2)
│   ├── 2.2 Replay an old good reading .................................. ✅ R1 seq + retained checks (T7)
│   ├── 2.3 Cut the node off (power / Wi-Fi jam) ........................ ✅ LWT + watchdog OFFLINE 30 s (T9)
│   ├── 2.4 MITM the Wi-Fi to rewrite readings .......................... ✅ mTLS (T5)
│   └── 2.5 Change the Node-RED flows (delete the alert rules)         [OR]
│       ├── open editor without login ................................... ✅ M6 adminAuth (T14)
│       └── take over the Pi                                          [OR]
│           ├── SSH brute force ......................................... ✅ keys only + fail2ban (T11)
│           ├── exposed service (xrdp/rpcbind/1883) ..................... ✅ ufw + removed (T12, T13)
│           └── exploit bridge/logshipper ............................... ⚠️ sandboxed users; Node-RED as pi (T16)
├── 3. Blind the security operator                                                              [OR]
│   ├── 3.1 Forge "all clear" on secmon/ ................................ ✅ M3 (T17)
│   └── 3.2 Bury real alerts in noise ................................... ⚠️ R2 burst rule; no rate limit (T8)
└── 4. Tamper with the stored record / backend (audit, recall decisions)                         [OR]
    ├── 4.1 Write/read Mobius with a fake origin ........................ ❌ Stage 11 M7 ACP (T19)
    └── 4.2 Sniff/alter gateway → Mobius HTTP ........................... ❌ Stage 11 M8 HTTPS (T20)
```

Cheapest remaining path today: **branch 4** (backend) — fixed by Stage 11. Every path through branches 1–3 is blocked
or raises an alert within 60 s.

---

## 4. Requirements traceability (RTM)

| Req | Requirement | Threats | Evidence | Status |
| :--- | :--- | :--- | :--- | :--- |
| `M1` | Unique X.509 identity per device | T1, T2 | Stage 9 `60_`, 61 | Tested-Pass (Pi test clients) · ESP32 flashing pending |
| `M2` | mTLS on 8883, 1883 closed | T1, T4, T5 | Stage 9 `62_`, `63_` | Tested-Pass |
| `M3` | Per-device topic ACL | T3, T6, T17 | Stage 9 `64_`, Stage 12 `93_` | Tested-Pass |
| `M4` | Signed updates + anti-rollback | T10 | Stage 9 `65_` | Tested-Pass (gateway updater) |
| `M5` | Gateway hardening (nmap, ufw, fail2ban) | T11, T12, T13 | Stage 10 `70_`–`73_` | Tested-Pass (Pi) · Mobius PC pending |
| `M6` | RBAC (Node-RED + OS/DB accounts) | T14, T15, T16, T21 | Stage 10 `72_`, `75_` | Tested-Pass (Pi) · DB accounts pending |
| `M7` | oneM2M ACP default deny (`4103`) | T19 | Stage 11 `80_`, `81_` | Not started |
| `M8` | TLS gateway → Mobius | T20 | Stage 11 `82_`, `83_` | Not started |
| `M9` | STRIDE threat model ≥ 12 + attack tree | all | this file | Done |
| `M10` | SOC dashboard ≥ 2 layers, ≥ 3 rules, 1 statistical, < 60 s | T2, T7, T8, T9, T11, T17 | Stage 12 `90_`, `91_`, `92_` | Tested-Pass |
| `M11` | Incident playbook + revocation drill | T2 | Stage 12 `92_`, [`incident-playbook.md`](incident-playbook.md) | Tested-Pass |
| `M12` | No PII + ≤ 90-day retention | T21 | Stage 11 `84_` | Not started |
| `SR-13/14` | Local + remote over-temp / door / mains / offline alerts | T9 | Stages 4–8 | Tested-Pass |
