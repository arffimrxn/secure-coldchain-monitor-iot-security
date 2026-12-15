# Stage 10 — Gateway Hardening & RBAC (`M5`, `M6`)

> **Status: 🟡 IN PROGRESS — only the BEFORE side is captured (15 Dec 2026).** One-person team.

**Goal:** Reduce the Raspberry Pi's attack surface (firewall, SSH key-only, `fail2ban`, least-privilege services,
OS updates) and require login for Node-RED, proven with before/after scans.

---

## 1. BEFORE evidence (15 Dec 2026, before Stage 9 and any hardening)

| File | How | Result |
| :--- | :--- | :--- |
| [`70_nmap_pi_before.txt`](70_nmap_pi_before.txt) | Laptop over Tailscale: `nmap --unprivileged -sT -sV -Pn -p 1-10000 100.71.50.103` | **5 open ports:** 22 ssh, 111 rpcbind, 1880 Node-RED, **1883 Mosquitto 2.0.21 (plaintext, version shown)**, 7070 AnyDesk |
| [`70_ports_before.txt`](70_ports_before.txt) | Pi: `ss -tlnp` | Same ports, all on `0.0.0.0` / `[::]` (every interface) |
| [`70_lynis_before.txt`](70_lynis_before.txt) | Pi: `sudo lynis audit system --quick` (`gateway/pi-setup/10_before_audit.sh`) | **Hardening index 61**, 255 tests, 2 warnings (no security repository configured, vulnerable packages installed), 50 suggestions |

**Findings to fix**
- `1883` plaintext MQTT, anonymous → **fixed in Stage 9** (closed; mTLS 8883 only).
- `1880` Node-RED editor and dashboard **without login**, on every interface.
- `7070` AnyDesk (remote desktop) listening on every interface — owner's tool, restrict rather than remove.
- `111` rpcbind not needed by this system.
- No firewall (`ufw` not installed), SSH accepts passwords, no `fail2ban`.
- Out-of-date / vulnerable packages, no security repository (lynis `PKGS-7388`, `PKGS-7392`).
- Node-RED and `bridge.py` run as the login user `pi`.

---

## 2. Planned hardening (⬜)

- [ ] OS updates (`apt full-upgrade`), security repository
- [ ] `ufw`: default deny incoming; allow `8883` from the LAN; `22` and `1880` only from Tailscale / LAN; AnyDesk restricted
- [ ] SSH key-only (`PasswordAuthentication no`, `PermitRootLogin no`, `MaxAuthTries 3`) + `fail2ban`
- [ ] Node-RED `adminAuth` (editor) + `httpNodeAuth` (dashboard) + `credentialSecret` (`M6`)
- [ ] `bridge.py` / `logshipper.py` as systemd services under their own users
- [ ] AFTER: `71_nmap_pi_after.txt`, `71_lynis_after.txt`, negative tests `73_`–`75_`
