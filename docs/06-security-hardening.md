# Stages 9–11 — Security hardening (mTLS, ACL, signed updates, firewall, RBAC, oneM2M ACP)

Full write-ups and evidence:
- **Stage 9 (`M1`–`M4`):** [`evidence/stage_9/09-mtls-acl-signed-updates.md`](evidence/stage_9/09-mtls-acl-signed-updates.md)
- **Stage 10 (`M5`, `M6`):** [`evidence/stage_10/10-gateway-hardening.md`](evidence/stage_10/10-gateway-hardening.md)
- **Stage 11 (`M7`, `M8`, `M12`):** [`evidence/stage_11/11-mobius-security.md`](evidence/stage_11/11-mobius-security.md)
- Threats and traceability: [`../security/threat-model.md`](../security/threat-model.md)

## Status

| Control | What | Status | Evidence |
| :--- | :--- | :--- | :--- |
| `M1` | Unique X.509 identity per device and service (CN = MQTT username) | ✅ Pi and both ESP32s | `60_`, `61_`, `63_64_` |
| `M2` | Mutual TLS 1.3 on `8883`, `1883` closed | ✅ | `62_`, `63_` |
| `M3` | Per-identity topic ACL, everything else denied | ✅ | `64_`, Stage 12 `93_` |
| `M4` | ECDSA-signed config updates + anti-rollback | ✅ (gateway updater) | `65_` |
| `M5` | Pi hardening: patches + auto-updates, ufw default deny (incl. Tailscale), SSH keys only, fail2ban, unused services off, sandboxed service users | ✅ Pi · 🟡 Mobius PC: closed on the LAN; VPN fix not scanned again | `70_`–`74_`, `85_` |
| `M6` | RBAC: Node-RED login page with 3 roles (admin / soc / clinic), server-side command guard, audit log | ✅ | `75_`, `76_` |
| `M7` | oneM2M ACP default deny (`RSC 4103`) | ✅ 12 / 12 access tests | `79_`, `81_`, `85_` |
| `M8` | HTTPS gateway → Mobius, server certificate checked | ✅ | `82_`, `83_`, `85_` |
| `M12` | No PII + ≤ 90-day retention purge | ✅ 95-day row deleted, 88-day row kept | `84_` |

## Before → after

| Check | Before (Stage 6/7 baseline) | After (Stages 9–11) |
| :--- | :--- | :--- |
| MQTT traffic | Readable JSON on `1883` ([`33_`](evidence/stage_6/33_plaintext_mqtt.png)) | TLS 1.3 only, 0 readable MQTT packets ([`62_`](evidence/stage_9/62_wireshark_tls_8883.png)) |
| Fake publish as `sensor01` | Accepted, anonymous ([`36_`](evidence/stage_6/36_spoofed_publish.png)) | No cert / foreign CA / wrong device → rejected ([`63_64_`](evidence/stage_9/63_64_mtls_acl_tests.txt)) |
| Tampered / old config | — | Rejected: bad signature, rollback ([`65_`](evidence/stage_9/65_updater_m4.png)) |
| Open ports on the Pi (Tailscale) | 5: `22`, `111` rpcbind, `1880`, `1883` plaintext MQTT, `7070` ([`70_`](evidence/stage_10/70_nmap_pi_before.txt)) | 3: `22`, `1880`, `8883` ([`71_`](evidence/stage_10/71_nmap_pi_after.txt)) |
| lynis hardening index | 61 | 67 |
| SSH password guessing | Possible | Keys only + fail2ban; failures alert the SOC tab |
| Mobius read as `Cfakehacker` | `200 / 2000`, reading returned ([`79_`](evidence/stage_11/79_before_open_access.txt)) | `403 / 4103` ([`81_`](evidence/stage_11/81_neg_4103_denied.txt)) |
| Gateway → Mobius traffic | Plain HTTP | TLS 1.3, 0 readable oneM2M text ([`82_`](evidence/stage_11/82_wireshark_https_mobius.png)) |
| Node-RED editor / dashboard | Open to anyone on the network | Login page, 3 roles, `clinic` denied commands ([`76_`](evidence/stage_10/76_clinic_rbac_denied.png)) |

## Problems & fixes

- Tailscale's own firewall rule bypassed ufw → `netfilter-mode=nodivert` ([`71a_`](evidence/stage_10/71a_finding_tailscale_bypass.txt)). The Mobius PC had the same problem and needed explicit block rules.
- fail2ban counted 0 key-only SSH failures → `mode = aggressive`.
- Windows OpenSSL rewrote `/CN=` and `/c/` paths → relative paths in `openssl.cnf`, `MSYS2_ARG_CONV_EXCL`.
- The login module's flow used `1883` → broker node switched to `gw.grp3.lab:8883` mTLS before deploying.

## Result

- [x] Stage 9 on the gateway (`M1`–`M4`) — both ESP32s connected over mTLS on 23 Dec 2026
- [x] Stage 10 on the Pi (`M5`, `M6`)
- [x] Stage 11: `M7`, `M8` and `M12`
- [ ] Stage 11: scan the Mobius PC over the VPN again to confirm the fix
