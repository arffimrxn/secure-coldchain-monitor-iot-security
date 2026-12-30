# Stage 10 — Gateway Hardening & RBAC (`M5`, `M6`)

> **Status: ✅ Raspberry Pi done (15 Dec 2026).** One-person team. Not covered here: the Windows Mobius/MySQL server
> (`74_`) — see [Stage 11](../stage_11/11-mobius-security.md).

**Goal:** Reduce the Raspberry Pi's attack surface (updates, firewall, SSH, `fail2ban`, least-privilege services)
and require login for Node-RED, proven with before/after scans.

All steps are scripts in [`gateway/pi-setup/`](../../../gateway/pi-setup/), run on the Pi with `sudo bash <script>`.
Access to the Pi is **Tailscale SSH** (tailnet identity, no password or key on the Pi), so locking down OpenSSH could
not lock us out; both firewall steps also reverted themselves after 10 minutes unless confirmed.

---

## 1. BEFORE (15 Dec 2026, before Stage 9 and any hardening)

| File | How | Result |
| :--- | :--- | :--- |
| [`70_nmap_pi_before.txt`](70_nmap_pi_before.txt) | Laptop over Tailscale: `nmap --unprivileged -sT -sV -Pn -p 1-10000 100.71.50.103` | **5 open:** 22 ssh, 111 rpcbind, 1880 Node-RED, **1883 Mosquitto 2.0.21 (plaintext, version shown)**, 7070 AnyDesk |
| [`70_ports_before.txt`](70_ports_before.txt) | Pi: `ss -tlnp` | All on `0.0.0.0` / `[::]` (every interface) |
| [`70_lynis_before.txt`](70_lynis_before.txt) | Pi: `lynis audit system --quick` ([`10_before_audit.sh`](../../../gateway/pi-setup/10_before_audit.sh)) | **Hardening index 61**, 2 warnings, 50 suggestions |

Findings: plaintext anonymous MQTT · Node-RED editor and dashboard **without login** · AnyDesk and rpcbind open on every
interface · no firewall · OpenSSH accepts passwords · no `fail2ban` · **231 packages out of date** · `bridge.py` run by hand as `pi`.

---

## 2. What was changed

| Step | Script | Change |
| :--- | :--- | :--- |
| A | [`10a_os_update.sh`](../../../gateway/pi-setup/10a_os_update.sh) | `apt full-upgrade` (231 packages, kernel 6.18.50 → 6.18.65, reboot); **`unattended-upgrades`** for daily security updates |
| — | Stage 9 | `1883` closed, Mosquitto mTLS `8883` + ACL |
| B | [`10b_harden.sh`](../../../gateway/pi-setup/10b_harden.sh) | **`ufw`** default deny incoming (rules below) · **rpcbind** disabled · **OpenSSH**: `PasswordAuthentication no`, `PermitRootLogin no`, `MaxAuthTries 3`, `LoginGraceTime 30`, `X11Forwarding no` · **fail2ban** `sshd` jail (5 fails / 10 min → 1 h ban, journal backend, `mode = aggressive`) · **bridge.py** and **logshipper.py** as systemd services under their own no-login users `bridge` / `logshipper`, own copies of their certificates in `/etc/grp3/pki`, sandboxed (`ProtectSystem=strict`, `ProtectHome`, `NoNewPrivileges`, no capabilities) |
| B2 | [`10b2_tailscale_ufw.sh`](../../../gateway/pi-setup/10b2_tailscale_ufw.sh) | `tailscale set --netfilter-mode=nodivert` so ufw also filters Tailscale traffic (see §3) · xrdp `3389` LAN only |
| C | [`10c_nodered_auth.sh`](../../../gateway/pi-setup/10c_nodered_auth.sh) | **RBAC (`M6`)**: `adminAuth` user **admin** (editor, all rights) and `httpNodeAuth` user **clinic** (dashboard only, cannot open the editor); passwords typed on the Pi, ≥ 12 characters, common words refused, only **bcrypt hashes** stored; random `credentialSecret` encrypts `flows_cred.json` |
| D | [`10d_after_audit.sh`](../../../gateway/pi-setup/10d_after_audit.sh) | AFTER evidence |

**Firewall rules** (`ufw status verbose` in [`72_hardening_status.txt`](72_hardening_status.txt)):

| Port | From | Why |
| :--- | :--- | :--- |
| 22/tcp | `tailscale0`, LAN `192.168.0.0/24` | SSH |
| 1880/tcp | `tailscale0`, LAN | Node-RED (login required) |
| 8883/tcp | `tailscale0`, LAN | MQTT mTLS (ESP32s on the LAN) |
| 7070/tcp, 3389/tcp | LAN only | Pi owner's AnyDesk / xrdp |
| 41641/udp | any | Tailscale direct connections |
| everything else | — | **denied** |

Least-privilege roles (`M6`): `admin` (Node-RED editor) · `clinic` (dashboard, view + breach buttons) · MQTT identities
`sensor01`/`sensor02`/`dashboard`/`bridge`/`logshipper` limited by the Stage 9 ACL · OS users `bridge` and `logshipper`
(no shell, no home, only their own key) · `pi` is the only sudo user.

---

## 3. Finding during the AFTER scan: Tailscale bypassed ufw

The first scan after step B still showed **3389 (xrdp) and 7070 (AnyDesk) open over Tailscale**, although ufw has
no rule for them from Tailscale. `iptables -S INPUT` showed why: `tailscaled` puts `-A INPUT -j ts-input` **before**
ufw, and `ts-input` contains `-i tailscale0 -j ACCEPT` — every device on the tailnet reached every port.
Fix: `netfilter-mode=nodivert` (step B2). Details: [`71a_finding_tailscale_bypass.txt`](71a_finding_tailscale_bypass.txt).

The same check also showed that fail2ban's default `sshd` filter ignores key-only rejections
(`Connection closed by authenticating user … [preauth]`): on the Pi's own SSH journal `fail2ban-regex` matched
**0 lines in `normal` mode and 5 in `aggressive` mode**, so the jail uses `mode = aggressive`.

---

## 4. AFTER

| File | Result |
| :--- | :--- |
| [`71_nmap_pi_after.txt`](71_nmap_pi_after.txt) | Over Tailscale **only 22, 1880, 8883 open**; 9 997 ports filtered (1883, 111, 3389, 7070 gone) |
| [`71_ports_after.txt`](71_ports_after.txt) | No `1883`, no `111` |
| [`71_lynis_after.txt`](71_lynis_after.txt) | **Hardening index 67** (was 61), warnings 2 → 1, suggestions 50 → 46. The remaining warning `PKGS-7388` is a false positive: `trixie-security` is configured in `debian.sources` (deb822 format lynis does not parse) |
| [`72_hardening_status.txt`](72_hardening_status.txt) | ufw rules, fail2ban jail, effective `sshd -T` settings, service users, `systemd-analyze security` **4.7 OK** for bridge and logshipper, 0 upgradable packages |
| [`73_75_negative_tests.txt`](73_75_negative_tests.txt) | Negative tests below ([`10_tests.sh`](../../../gateway/pi-setup/10_tests.sh), no sudo) |

| # | Test | Type | Expected | Result |
| :--- | :--- | :--- | :--- | :--- |
| 71 | Port scan over Tailscale | Before/after | Only needed ports | ✅ 5 → 3 open |
| 73 | OpenSSH login with a password | Negative | Rejected | ✅ `Permission denied (publickey)` |
| 73b | OpenSSH login as `root` | Negative | Rejected | ✅ `Permission denied (publickey)` |
| 73c | Failed logins reach the SOC | Positive (Stage 12 R2) | Layer 2 alert | ✅ `ssh_failed_login` HIGH on `secmon/gateway/alerts`; the nmap scan itself raised `tls_handshake_fail` HIGH |
| 75 | Node-RED `/flows`, `/settings`, `/ui/` without login | Negative (`M6`) | 401 | ✅ 401 / 401 / 401 |
| 75b | Dashboard with a wrong password | Negative (`M6`) | 401 | ✅ 401 |
| 75c | Editor token with a wrong password | Negative (`M6`) | Refused | ✅ 403 |
| 72 | Services after reboot + hardening | Positive | All running, dashboard on mTLS | ✅ mosquitto, nodered, bridge (`bridge`), logshipper (`logshipper`), fail2ban active; Node-RED `Connected to broker … mqtts://gw.grp3.lab:8883` |

---

## 5. 📸 Screenshots

| File | Shows |
| :--- | :--- |
| `72_terminal_hardening.png` | `10d_after_audit.sh` output: ufw rules, fail2ban jail, `sshd` settings, service users, sandbox 4.7 OK, lynis **67** |
| `75_nodered_login_dashboard.png` | `http://100.71.50.103:1880/ui` asks for a login (`httpNodeAuth`, user `clinic`) |
| `75_nodered_login_editor.png` | `http://100.71.50.103:1880` shows the Node-RED login page (`adminAuth`, user `admin`) |

![Hardening status after Stage 10](72_terminal_hardening.png)

![Dashboard login](75_nodered_login_dashboard.png)

![Editor login](75_nodered_login_editor.png)

## 5b. Upgrade: dashboard login page + 3 roles (16 Dec 2026)

The browser pop-up (`httpNodeAuth`, one user) was replaced by a team-built login module,
[`gateway/nodered_auth.js`](../../../gateway/nodered_auth.js) (by Haru), installed with
[`10e_nodered_login.sh`](../../../gateway/pi-setup/10e_nodered_login.sh) (`--undo` restores the backups).

| Role | User | Node-RED editor | Dashboard `/ui` | Breach Trigger / Clear |
| :--- | :--- | :--- | :--- | :--- |
| `admin` | admin | full (`*`) | ✅ | ✅ |
| `soc_operator` | soc | read-only | ✅ | ✅ |
| `clinic_viewer` | clinic | ❌ no access | ✅ view | ❌ "Access denied" (server-side `RBAC Command Guard`) |

- Login page `/ui/login`; passwords stored as **scrypt** hashes in `~/.node-red/auth-users.json` (mode 600, git-ignored),
  set with `manage_users.js` which asks for them hidden (never on the command line).
- 5 wrong passwords in 5 min → 60 s lockout (HTTP 429); CSRF token on the login form; HttpOnly + SameSite=Strict session
  cookie; 30 min idle / 8 h absolute timeout; live dashboard data (Socket.IO) refused without a session.
- Every login, failure, lockout, RBAC denial and flow deploy is written to a **SHA-256 hash-chained** `audit.jsonl`
  (`node manage_users.js verify-audit audit.jsonl`) and shown on the SOC tab as rule **R4**.
- The flow's MQTT broker was changed from Haru's `localhost:1883` to our `gw.grp3.lab:8883` mTLS (`tls-dashboard`).

Tests: [`76_nodered_login_rbac_tests.txt`](76_nodered_login_rbac_tests.txt) — 76a redirect to login, 76c API 401,
76d Socket.IO `Unauthorized`, 76e no CSRF → 403, 76f editor 401 / 403, 76g no Basic pop-up, 76h audit chain valid.
76i (browser, `clinic`): **Trigger Security Breach** → toast *"Access denied: 'breach' requires SOC Operator or Admin role"*
and a CRITICAL R4 `RBAC denied … attempted 'breach' on campus/sensor01/cmd` row; no command is published.

| File | What |
| :--- | :--- |
| `76_login_page.png` | New `/ui/login` page (3 roles, audit notice) |
| `76_clinic_dashboard_readonly.png` | Signed in as `clinic` (CLINIC STAFF badge, read-only notice, R4 sign-in events) |
| `76_clinic_rbac_denied.png` | `clinic` presses Trigger Breach → RBAC Denied toast + CRITICAL R4 audit row |

![Login page](76_login_page.png)

![Clinic user is read-only](76_clinic_dashboard_readonly.png)

![Clinic user denied the breach command](76_clinic_rbac_denied.png)

---

## 6. Limitations

- **Windows Mobius/MySQL server** (`74_`, firewall `Mobius-7579-Gateway-Only`, MySQL `3306`): done in [Stage 11](../stage_11/11-mobius-security.md).
- Node-RED still runs as `pi` (needs its files in `/home/pi/.node-red` and the dashboard certificate).
- ~~The `clinic` dashboard user can press the breach buttons~~ — fixed by the 3-role login (5b).
- The dashboard is plain HTTP (over Tailscale / LAN), so the session cookie is not marked `Secure`; HTTPS on 1880 would fix it.
- Sessions are kept in memory: restarting Node-RED logs everyone out.
- A fail2ban ban could not be demonstrated: remote SSH arrives over Tailscale SSH (not OpenSSH) and `127.0.0.1` is never banned.
- If the Pi moves to another Wi-Fi, the LAN subnet in the ufw rules (`192.168.0.0/24`) must be updated (re-run `10b_harden.sh`).

## 7. Result

- [x] `M5` gateway hardened: updates + automatic security updates, default-deny firewall that also covers Tailscale, SSH keys only, fail2ban, unused service off, services as sandboxed non-login users — lynis 61 → 67, open ports 5 → 3
- [x] `M6` RBAC: Node-RED login page with 3 roles (`admin` / `soc` / `clinic`), hash-chained audit log, MQTT ACL per identity, separate OS users per service
