# Stage 11 — Mobius security: access policy, HTTPS, retention (`M7`, `M8`, `M12`, rest of `M5`)

> **Status, 30 Dec 2026:** `M7` ✅ · `M8` ✅ · `M12` ✅ · `M5` on the Mobius PC 🟡 closed on the LAN. Four extra ports
> answered over the VPN. The team reports this is fixed, but it has not been scanned again.

**Goal:** close finding F4 (any name could read Mobius) and F6 (plain HTTP between the gateway and Mobius),
and delete readings before they are 90 days old.

Scripts: [`gateway/mobius/`](../../../gateway/mobius/) and [`gateway/bridge.py`](../../../gateway/bridge.py). They contain no secrets.
On the test day the Pi and the Mobius PC were on a phone hotspot, and the bridge reached Mobius over Tailscale
(`mobius.grp3.lab` = `100.74.23.28` in the Pi's `/etc/hosts`).

## 1. What was changed

| Control | Change |
| :--- | :--- |
| `M7` | `defaultAccessPolicy = enable` (default deny). One ACP per device: `Csensor0x` may only create, `Cdashboard` may only read and discover. The superuser origin was changed to a random value. |
| `M8` | Mobius runs HTTPS on 7579 with a certificate from the group CA (`CN=mobius.grp3.lab`, serial 1008). `bridge.py` checks it against `ca.crt`. |
| `M12` | MySQL event `purge_telemetry_90d` runs every hour and deletes readings older than 89 days. Only readings (`ty = 4`) are deleted, never devices, containers or ACPs. |
| `M5` | Firewall rule `Mobius-7579-Gateway-Only` lists only the Pi. `MySQL-Block-External` blocks 3306 and 33060. Four broad rules were disabled. Mobius logs in to MySQL as `mobius_app`, not `root`. |

## 2. Tests

| # | Test | Type | Expected | Result |
| :--- | :--- | :--- | :--- | :--- |
| 79 | Read as `Cfakehacker`, before | Baseline (F4) | `200 / 2000` | Reading returned ([`79_`](79_before_open_access.txt)) |
| 80 | Create the access policies and link them to both sensors | Positive (`M7`) | All steps OK | ✅ Policies linked ([`80_`](80_acp_created.png)) |
| 81a | Same request, after | Negative (`M7`) | `403 / 4103` | ✅ `ACCESS DENIED` ([`81_neg`](81_neg_4103_denied.txt)) |
| 81b | 12 access tests over HTTPS: 4 allowed, 8 denied | Both (`M7`) | 12 / 12 | ✅ 12 / 12 ([`81_`](81_acp_test_results.txt)) |
| 82 | Capture between the Pi and Mobius | Positive (`M8`) | TLS only | ✅ TLS 1.3, 0 readable oneM2M text ([`82_` pcap](82_https_mobius.pcap)) |
| 83a | Bridge stores live readings over HTTPS | Positive (`M8`) | `201 / 2001` | ✅ Both sensors ([`83_`](83_bridge_https_201.txt)) |
| 83b | Plain HTTP to 7579 | Negative (`M8`) | No data | ✅ curl error 52, empty reply ([`83_neg`](83_neg_http_and_untrusted.txt)) |
| 83c | HTTPS without the group CA | Negative (`M8`) | Refused | ✅ curl error 60 |
| 84 | 95-day row deleted, 88-day row kept | Both (`M12`) | Only the old row is deleted | ✅ `age95` deleted; `age88` and `fresh` kept (before [`84a_`](84a_before.png), after [`84b_`](84b_after.png)) |
| 84c | Database user that Mobius uses | Positive (`M5`) | Not `root` | ✅ `mobius_app` ([`84c_`](84c_mobius_app_user.png)) |
| 85 | Second check from the Pi, run separately at 22:23 | Both | Same results | ✅ `M7` and `M8` confirmed. Ports: see below ([`85_`](85_live_retest_from_pi.txt)) |
| 74 | Scan of all 65,535 ports from Kali on the same hotspot | Negative (`M5`) | All filtered | ✅ No port answered ([`74_`](74_server_firewall_neg.png)). The PC replied to ping, so it was reachable ([`74a_`](74a_kali_ping_mobius.png)) |
| 74b | 8 ports checked from the Pi | Both (`M5`) | Only 7579 | ✅ LAN: only 7579 · 🟡 VPN: 135, 139, 445 and 1883 also answered ([`74b_`](74b_port_check_from_pi.txt)) |

Ports on the Mobius PC, tested from the Pi (tests 85 and 74b, 28 and 29 December, before the VPN fix):

| Port | Hotspot (LAN) | Tailscale (VPN) |
| :--- | :--- | :--- |
| 7579 Mobius | Open (allowed) | Open (allowed) |
| 3306, 33060 MySQL | Blocked | Blocked |
| 3389 Remote Desktop | Blocked | Blocked |
| 1883 old lab broker | Blocked | ⚠️ **Open** |
| 445 file sharing | Blocked | ⚠️ **Open** |
| 135, 139 Windows services | Blocked | ⚠️ **Open** |

![Encrypted traffic between the Pi and Mobius](82_wireshark_https_mobius.png)

![Bridge log over HTTPS](83_bridge_https_201.png)

![Retention test, before](84a_before.png)

![Retention test, after](84b_after.png)

![Port scan of the Mobius PC](74_server_firewall_neg.png)

## 3. Problems found

- **The first port scan was not valid.** It showed all four ports as `filtered`, but the scanning machine was not in the
  tailnet, so it never reached the PC. Test 85 showed that 1883 does answer over the VPN. The scan was repeated on
  29 December from Kali on the same hotspot (test 74).
- **The VPN goes around the Windows firewall**, as it did on the Pi ([`71a_`](../stage_10/71a_finding_tailscale_bypass.txt)).
  Tailscale adds its own allow rule. An explicit block rule works, which is why MySQL is closed. Fix: block rules for
  135, 139, 445 and 1883 on the Tailscale interface, and for 7579 from Tailscale IPv6 addresses. The team reports the
  ports are now blocked. No new scan has been saved.

## 4. Remaining risks

- Mobius trusts the name in `X-M2M-Origin`. A program that calls itself `Csensor01` passes the access policy. The firewall
  reduces this, because only the gateway is allowed to reach port 7579. A client certificate for each name would close it.
- A device keeps full rights on its own container, because Mobius always lets the creator in.
- HTTPS protects the link. The data inside MySQL is not encrypted.

## 5. Result

- [x] `M7` default-deny access policy, unknown names get `4103`
- [x] `M8` HTTPS with a checked server certificate
- [x] `M12` old rows deleted, newer rows kept
- [x] `M5` on the LAN: no port open to an attacker
- [ ] `M5` on the VPN: scan again to confirm the fix
