# Stage 9 — PKI, Mutual TLS (`8883`), Topic ACLs & Signed Updates (`M1–M4`)

> **Status: ✅ done — Pi side 15 Dec 2026, both ESP32s flashed and connected 23 Dec 2026.** One-person team.
> `M1`–`M4` are working on the gateway: every client that connects today (dashboard, bridge, logshipper and the
> test identities `sensor01`/`sensor02`) uses its own certificate on `8883`; `1883` is closed.
> Both ESP32s connect over mTLS on 8883 since 23 Dec 2026 (test 61).

**Goal:** Remove plaintext MQTT (`1883`) and anonymous publishing: unique X.509 identity per device (`M1`),
mutual TLS on `8883` (`M2`), per-device topic ACLs (`M3`), and ECDSA-signed config updates with
anti-rollback (`M4`).

| Where | Task | Status |
| :--- | :--- | :--- |
| Laptop | 9.1 PKI — `bash gateway/make_pki.sh` → `~/grp3-pki/` (outside the repo) | ✅ 10 Dec |
| Laptop | 9.4 signing key — `gateway/updater/sign_config.sh` → `~/grp3-pki/signing/` | ✅ 10 Dec |
| Laptop | 9.7 `gateway/updater/updater.py` + tests `65_` | ✅ 10 Dec |
| Pi | 9.2 Mosquitto `8883` + ACL, `1883` closed — `gateway/pi-setup/09_mosquitto_mtls.sh` | ✅ 15 Dec |
| Pi | 9.3 `bridge.py` on TLS as `bridge` | ✅ 15 Dec (Mobius itself not reachable — Stage 11) |
| Pi | 9.6 Node-RED broker on TLS as `dashboard` | ✅ 15 Dec |
| Pi | Tests `60_`, `62_`–`64_` | ✅ 15 Dec |
| Laptop + ESP32 | 9.5 compile + flash both nodes, test `61_` with real nodes | ✅ 23 Dec 2026 (demo hotspot) |

---

## 0. PKI (Task 9.1, `M1`) — done on the laptop

`bash gateway/make_pki.sh` created an EC P-256 CA and one certificate per identity in `C:\Users\USER\grp3-pki`
(**outside the repo**; re-running keeps existing keys):

| Identity | CN = MQTT username | Used by |
| :--- | :--- | :--- |
| `server` | SAN `DNS:gw.grp3.lab, DNS:localhost, IP:127.0.0.1, IP:100.71.50.103` | Mosquitto on `8883` |
| `sensor01`, `sensor02` | `sensor01`, `sensor02` | ESP32 nodes |
| `dashboard`, `bridge`, `logshipper` | same as file name | Node-RED, `bridge.py`, `logshipper.py` |

- `ca/` — `ca.key` (**never leaves the laptop**), `ca.crt`, CRL database for the revocation drill (`M11`), `ca.crl`
- `pi/` — copy to `~/pki` on the Pi (`scp -r pi/* pi@100.71.50.103:~/pki/`)
- `esp32/sensor0X_tls.h` — paste into that node's git-ignored `secrets.h`
- Evidence: [`60_pki_certs.txt`](60_pki_certs.txt) — subject, issuer, expiry, SAN and key usage of every certificate, all verify against `ca.crt` (public parts only).

- [x] `.gitignore` covers `*.key`, `*.pem`, `*.csr`, `*.srl`, `*.crl`, `pki/`, `fw_sign.*` (except `fw_sign.pub`). Still check `git status` before every commit.
- [x] On the Pi: `/etc/hosts` contains `127.0.0.1 gw.grp3.lab` (added by `09_mosquitto_mtls.sh`).
- [x] **Before** side: Stage 6 [`33_plaintext_mqtt.png`](../stage_6/33_plaintext_mqtt.png) (readable JSON on 1883) and [`36_spoofed_publish.png`](../stage_6/36_spoofed_publish.png).

---

## 1. Task 9.5 — ESP32 firmware on `WiFiClientSecure` (`M1`, `M2`)

Both sketches switch to `WiFiClientSecure` on `8883` when `secrets.h` defines `BROKER_TLS_NAME`;
without it they stay on the Stage 6 plaintext `1883` baseline. The Pi's LAN IP is **`192.168.0.24`** (friend's Wi-Fi).

- [ ] In each node's **git-ignored** `secrets.h` (template: `secrets.h.example`):
  - `MQTT_HOST` = the Pi's **LAN** IP (the ESP32 is not on Tailscale), `MQTT_PORT 8883`
  - `BROKER_TLS_NAME "gw.grp3.lab"` (the ESP32 cannot verify an IP against the cert; it verifies this name)
  - paste `~/grp3-pki/esp32/sensor01_tls.h` (Node 1) / `sensor02_tls.h` (Node 2): `BROKER_TLS_NAME`, `CA_CERT`, `CLIENT_CERT`, `CLIENT_KEY`
- [x] Code: `WiFiClientSecure` is used automatically when `BROKER_TLS_NAME` is defined, otherwise plain `WiFiClient` on 1883 (both sketches). Not compiled yet — no Arduino toolchain on the laptop used.
- [x] **Wait for NTP before TLS.** `configTime()` is already called on Wi-Fi connect, but the code does not wait
  for a valid clock. Skip the MQTT attempt until `time(nullptr) > 1700000000` (a 2023+ date). Without this the
  ESP32 thinks it is 1970 and rejects the certificate as "not yet valid". Keep the sensor/buzzer loop running while waiting.
- [x] Open the TLS socket yourself, then let `PubSubClient` reuse it (it only reconnects when the socket is closed):
  ```cpp
  IPAddress brokerIP; brokerIP.fromString(MQTT_HOST);
  if (!wifiClient.connected()) {
    wifiClient.connect(brokerIP, MQTT_PORT, BROKER_TLS_NAME, CA_CERT, CLIENT_CERT, CLIENT_KEY);
  }
  if (wifiClient.connected() && mqtt.connect(DEVICE_ID, TOPIC_TELEMETRY, 1, false, lwt)) { ... }
  ```
  Keep `DEVICE_ID` = certificate CN (`sensor01` / `sensor02`): with `use_identity_as_username` the CN is the ACL username.
- [ ] Flash both boards; Serial Monitor shows the connection on `8883` and telemetry keeps flowing.
- [ ] Dashboard shows both nodes **ONLINE** again (System Overview links animated).

**If it fails:** `rc=-2` / handshake error → check the clock first, then that `BROKER_TLS_NAME` matches the
server cert SAN (`DNS:gw.grp3.lab`), then that the right client cert/key pair is loaded.

---

## 2. Broker (9.2), bridge (9.3) and dashboard (9.6) on the Pi ✅

**Mosquitto** — `sudo bash gateway/pi-setup/09_mosquitto_mtls.sh` (backs up `/etc/mosquitto` first; `--undo` restores 1883):
- `listener 8883`, `require_certificate true`, `use_identity_as_username true` (certificate CN = username),
  `allow_anonymous false`, `crlfile ca.crl` (ready for the `M11` revocation drill), minimum TLS 1.2 (TLS 1.3 negotiated).
- `stage6-plain.conf` renamed to `.disabled` → `1883` closed.
- ACL (`/etc/mosquitto/acl.conf`, default deny):

| Identity | May write | May read |
| :--- | :--- | :--- |
| `sensor01` | `campus/sensor01/telemetry` | `campus/sensor01/cmd` |
| `sensor02` | `campus/sensor02/telemetry` | `campus/sensor02/cmd` |
| `dashboard` | `campus/sensor01/cmd` | `campus/+/telemetry`, `secmon/#` |
| `bridge` | — | `campus/+/telemetry` |
| `logshipper` | `secmon/gateway/alerts` | — |

**bridge.py** — connects to `gw.grp3.lab:8883` with `~/pki/bridge.*` (defaults; `MQTT_PORT=1883` keeps the old baseline). Verified: `Connected to Mosquitto: Success` and telemetry received. Forwarding to Mobius is Stage 11 (Mobius PC not on this network).

**Node-RED** — the single broker config node now uses `gw.grp3.lab:8883` with a `tls-config` node that points to
`/home/pi/pki/dashboard.crt|key` and `ca.crt` **by file path** (Node-RED runs as `pi`), with server-certificate
verification on. No key or certificate text is in `gateway/dashboard.json`, so `credentialSecret` is not needed for this
(still planned for Stage 10). Log: `Connected to broker: nodered-dashboard@mqtts://gw.grp3.lab:8883`.

**logshipper.py** (Stage 12 Layer 2) — connects as `logshipper` and turned the rejected handshakes of test 63 into
`tls_handshake_fail` HIGH alerts on `secmon/gateway/alerts`. Mosquitto 2.0 only logs ACL denials (`Denied PUBLISH`) at
debug level, which was left off to keep the log small, so test 64 is not forwarded — the client still gets `Not authorized`.

---

## 3. Evidence tests (`61_` – `64_`) — 15 Dec 2026

`bash gateway/pi-setup/09_tests.sh` on the Pi (no sudo) runs 61/63/64 and prints the broker log;
output: [`63_64_mtls_acl_tests.txt`](63_64_mtls_acl_tests.txt). Capture: `sudo bash gateway/pi-setup/09_capture_tls.sh`.

| # | Test | Type | Expected | Result |
| :--- | :--- | :--- | :--- | :--- |
| 61 | Every identity connects on 8883 with its own certificate | Positive (`M1`, `M2`) | Broker log shows CN as username | ✅ `bridge`, `dashboard`, `logshipper`, `sensor01`, `sensor02` (test clients, 15 Dec); ✅ both real ESP32s, 23 Dec 2026 |
| 62 | Traffic is encrypted | Positive (`M2`) | TLS handshake + Application Data only | ✅ [`62_tls_8883.pcapng`](62_tls_8883.pcapng): 5 × `Client Hello (SNI=gw.grp3.lab)`, **TLS 1.3**, 0 readable MQTT packets, 0 frames with `sensor01`/`temp`/`campus` ([`62_tls_8883_analysis.txt`](62_tls_8883_analysis.txt)). Before: [`33_`](../stage_6/33_plaintext_mqtt.png) readable JSON |
| 63a | Plaintext `1883` | Negative (`M2`) | Refused | ✅ `Error: Connection refused` on `192.168.0.24:1883`; from the laptop over Tailscale `1883 filtered`, `8883 open` |
| 63b | TLS without a client certificate | Negative (`M2`) | Rejected | ✅ connection lost; broker: `peer did not return a certificate` |
| 63c | Self-made certificate `CN=sensor01` from another CA | Negative (`M1`) | Rejected | ✅ connection lost; broker: `certificate verify failed` |
| 64 | `sensor02` certificate publishes to `campus/sensor01/telemetry` | Negative (`M3`) | Not authorized, not delivered | ✅ `Publish 1 failed: Not authorized.`; the dashboard identity did not receive it. Before: [`36_`](../stage_6/36_spoofed_publish.png) spoof accepted |
| 64b | `sensor01` publishes to its own topic | Positive (`M3`) | Delivered | ✅ received by `dashboard` |
| 64c | `dashboard` identity publishes telemetry | Negative (`M3`) | Not authorized | ✅ `Publish 1 failed: Not authorized.` |

**Stage 12 re-test after mTLS** (the 1883 commands in `stage_12` no longer work):
R2 must be sent as `logshipper` (`--cert logshipper.crt --key logshipper.key -t secmon/gateway/alerts`) and the R3 flood as
`sensor01`; the dashboard identity is **not** allowed to publish to either topic.

---

## 4. Task 9.7 — Signed config update & anti-rollback (`M4`) ✅

- `gateway/updater/sign_config.sh <config.json>` — signs with `~/grp3-pki/signing/fw_sign.key` (ECDSA P-256 / SHA-256), writes `<config.json>.sig`. The private key stays on the laptop; only `fw_sign.pub` goes to the device.
- `gateway/updater/updater.py` — verifies the signature with `fw_sign.pub` (`openssl` CLI, no extra package) **before** parsing; rejects `version <= current` (starts at `2`); stores the accepted version atomically.
- `bash gateway/updater/run_m4_tests.sh` — runs all tests below in a throw-away folder. Output: [`65_updater_m4.txt`](65_updater_m4.txt) (10 Dec 2026).

| # | Test | Type | Expected | Result |
| :--- | :--- | :--- | :--- | :--- |
| 65a | Valid `config_v3.json` + signature | Positive | `ACCEPTED: applying version 3` | ✅ |
| 65b | `temp_high_c` 8.0 → 80.0, old signature kept | Negative (tamper) | `REJECTED: invalid signature` | ✅ |
| 65c | Genuine signed `version: 2` after v3 installed | Negative (rollback) | `REJECTED: rollback attempt` | ✅ `(version 2 <= current 3)` |
| 65d | Same signed v3 replayed | Negative (replay) | `REJECTED: rollback attempt` | ✅ `(version 3 <= current 3)` |
| 65e | Valid-looking v3 signed with an attacker's own key | Negative (forged) | `REJECTED: invalid signature` | ✅ |

---

## 5. 📸 Evidence

| File | Shows | Status |
| :--- | :--- | :--- |
| [`60_pki_certs.txt`](60_pki_certs.txt) | Every certificate: subject, issuer, SAN, key usage, chain check | ✅ |
| [`63_64_mtls_acl_tests.txt`](63_64_mtls_acl_tests.txt) | Tests 61, 63a–c, 64a–c with broker log | ✅ |
| [`62_wireshark_tls_8883.png`](62_wireshark_tls_8883.png), [`62_tls_8883.pcapng`](62_tls_8883.pcapng) + [`62_tls_8883_analysis.txt`](62_tls_8883_analysis.txt) | Encrypted traffic (After; Before = `33_`) | ✅ |
| [`65_updater_m4.png`](65_updater_m4.png) + [`65_updater_m4.txt`](65_updater_m4.txt) | 65a – 65e | ✅ |
| [`61_esp32_mtls_log.txt`](61_esp32_mtls_log.txt) | Both real ESP32s on 8883: broker log and Node 1 serial output | ✅ |
| [`61_dashboard_nodes_online.png`](61_dashboard_nodes_online.png), [`61b_dashboard_live_charts.png`](61b_dashboard_live_charts.png) | Dashboard on the Pi with both real nodes ONLINE | ✅ |

---

![Wireshark: TLS on 8883 — SNI gw.grp3.lab, only Application Data](62_wireshark_tls_8883.png)

`62_wireshark_tls_8883.png` — filter `tls.handshake.type == 1 || tls.app_data`: every packet after the `Client Hello
(SNI=gw.grp3.lab)` is encrypted `Application Data`; no MQTT topic or JSON is readable (compare `33_`). The Client Hello's
`Version: TLS 1.2 (0x0303)` is the fixed legacy field every TLS 1.3 client sends; the negotiated version is TLS 1.3
(`supported_versions`, see [`62_tls_8883_analysis.txt`](62_tls_8883_analysis.txt)).

![M4 signed config update and anti-rollback: 1 accepted, 4 rejected](65_updater_m4.png)

`65_updater_m4.png` — `run_m4_tests.sh`: the tampered file (`temp_high_c 8.0 → 80.0`) and the attacker-signed file fail the
signature check, the genuine v3 is applied, and both the older signed v2 and a replay of v3 are refused as rollbacks.

## 6. Result

- [x] `M1` unique X.509 identity per device and service (7 certificates, CN = username)
- [x] `M2` mutual TLS on 8883, 1883 closed (TLS 1.3, no plaintext in capture), both ESP32s connected
- [x] `M3` per-device topic ACLs enforced (spoof and dashboard publish denied)
- [x] `M4` signed updates with anti-rollback

**Next:** Stage 10 — gateway & server hardening, RBAC (`M5`, `M6`).
