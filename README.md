# Secure Cold-Chain Vaccine-Fridge Monitor

An IoT system that monitors a vaccine refrigerator (temperature, door, mains power) and
**treats security as a first-class requirement** — device identity, encrypted transport,
least-privilege access, monitoring and incident response — built and tested end to end.

> Course: IIB20804 IoT Application Security · Mini Project
> Author: **Ariff Imran bin Alwi** (edge gateway & integration) · team project (see Credits)
> Status: Stages 0–12 built and tested. Open points are listed in `docs/evidence/stage_11/11-mobius-security.md`.

---

## Why this project

Vaccines spoil silently. A fridge that drifts above 8 °C, a door left ajar, or a power cut
can destroy a whole batch — and an *attacker* who can forge or suppress those alerts is a
safety problem, not just a security one. This project builds the monitor **and** the
defences, then proves both with evidence.

## Architecture (target)

```
2× ESP32 nodes  ──MQTTS──►  Raspberry Pi 4 (edge gateway)  ──HTTPS──►  Backend server      ──►  Dashboards
  Node 1: temp,              Mosquitto broker (mTLS, ACL)              Mobius oneM2M IN-CSE       - clinic staff
  door, buzzer,              bridge.py (forward over HTTPS)           MySQL (retention)          - security ops
  security LED               device auth, revocation                  Node-RED / Grafana
  Node 2: power-loss                                                  (monitoring, ≥3 alerts)
```

Full diagram: `docs/00-architecture.md` (and the editable `target_architecture.drawio`).

## Security highlights (what to look at)

| Area | Control | Evidence |
|------|---------|----------|
| Identity | Unique X.509 per device, no shared creds | `docs/06-security-hardening.md` |
| Transport | Mutual TLS; plaintext MQTT (1883) closed | before/after Wireshark capture |
| Access | Per-topic broker ACLs + oneM2M ACP (default-deny) | denied-origin RSC 4103 |
| Hardening | Host firewall, before/after port scans | nmap before/after |
| Monitoring | ≥3 alert rules across ≥2 layers, <60 s detect | dashboard screenshots |
| Response | Incident playbook + device revocation rehearsal | `security/incident-playbook.md` |
| Privacy | Data minimisation, ≤90-day retention | `docs/` + retention job |

## Repo layout

```
docs/            build log, one file per stage + evidence/ (photos, screenshots, pcaps)
firmware/        ESP32 sketches (node1_fridge, node2_power) — secrets kept OUT of git
gateway/         Mosquitto config/ACL + bridge.py (Raspberry Pi 4), mobius/ access policy + clean-up scripts
security/        threat model (STRIDE + MTSFB), RTM, incident playbook
```

## 🔒 Secrets policy (read before your first commit)

**No Wi-Fi passwords, MQTT passwords, or private keys/certs ever go in git.**
Each node has a git-ignored `secrets.h`; copy it from the committed `secrets.h.example`:

```bash
cp firmware/node1_fridge/secrets.h.example firmware/node1_fridge/secrets.h
# edit secrets.h with your real values — it is already in .gitignore
```

`.gitignore` blocks `secrets.h`, `*.key`, `*.pem`, private `*.crt`, and build output.

## Build stages

- [x] Stages 0–1 — Toolchain + security LED (`docs/evidence/stage_1/01-toolchain-setup.md`)
- [x] Stage 2 — DS18B20 temperature probe (`docs/evidence/stage_2/02-ds18b20-temperature.md`)
- [x] Stage 3 — Reed switch door sensor (`docs/evidence/stage_3/03-reed-switch-door.md`)
- [x] Stage 4 — Buzzer alarms, Node 1 complete (`docs/evidence/stage_4/04-buzzer-alarms.md`)
- [x] Stage 5 — Node 2: 5 V power-loss detection (`docs/evidence/stage_5/05-node2-power.md`)
- [x] Stage 6 — Wi-Fi + MQTT baseline (insecure, measured) (`docs/evidence/stage_6/06-mqtt-baseline.md`)
- [x] Stages 7–8 — Gateway + Mobius oneM2M, dashboards and command path (`docs/05-gateway-mobius.md`, `docs/evidence/stage_7/`, `docs/evidence/stage_8/` incl. `08b-dashboard-redesign.md`)
- [x] Stage 9 — mTLS on 8883, per-device certificates and ACL, signed config updates (`M1`–`M4`) (`docs/evidence/stage_9/09-mtls-acl-signed-updates.md`) · both ESP32s connected over mTLS
- [x] Stage 10 — Pi hardening: ufw, SSH keys + fail2ban, patching, service users; Node-RED login (`M5`, `M6`) (`docs/evidence/stage_10/10-gateway-hardening.md`)
- [x] Stage 11 — Mobius oneM2M ACP, HTTPS gateway → Mobius, 90-day retention (`M7`, `M8`, `M12`) (`docs/evidence/stage_11/11-mobius-security.md`) · VPN port fix still to be scanned again
- [x] Attack test from Kali Linux, 28 and 29 December 2026 (`docs/evidence/attack_test/`)
- [x] Stage 12 — SOC rules (`M10`), revocation drill + incident playbook (`M11`), STRIDE threat model + attack tree + RTM (`M9`) (`docs/07-threat-model.md`, `security/`, `docs/evidence/stage_12/`)

## Standards referenced

oneM2M / ITU-T Y.4500.3 (Mobius) · ITU-T X.1352 & X.1361 · MTSFB IoT SSP · ETSI EN 303 645 ·
NIST IR 8259A · IEC 62443 · PDPA 2010.

## Credits

Team project — roles: Ariff (edge gateway & integration), Wan (ESP32 nodes/firmware),
Luqman (backend platform & dashboards), Zainul (security testing, threat model & RTM).
