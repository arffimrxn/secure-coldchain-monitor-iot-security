# Attack test from Kali Linux (28 and 29 December 2026)

We attacked our own system from a separate Kali Linux computer (`172.20.10.8`) on the same phone hotspot.
Pi: `172.20.10.13`. Mobius PC: `172.20.10.3`.

| Attack | What happened | Result | Evidence |
| :--- | :--- | :--- | :--- |
| Scan all ports of the Pi | Only 8883 was open. R2 alert on the SOC page | Blocked | [`86_` scan](86_kali_scan_pi.txt), [alert](86_soc_alert_kali_scan.png) |
| Scan all ports of the Mobius PC | No port answered | Blocked | [`74_`](../stage_11/74_server_firewall_neg.png) |
| Check TLS versions | Only TLS 1.2 and 1.3 are on | Pass | [`87_1c`](87_1c_sslscan_tls_versions.png) |
| Subscribe with no certificate | Refused, R2 alert | Blocked | [`87_2a`](87_2a_subscribe_no_cert.png), [alert](87_2a_soc_alert.png) |
| Send -99 °C with no certificate | Refused | Blocked | [`87_3a`](87_3a_publish_no_cert.png) |
| Stolen Node 2 key on the Node 1 topic | Not authorized (RC 135) | Blocked | [`87_3b`](87_3b_stolen_cert_not_authorized.png) |
| Read Mobius from Kali | Timed out, blocked by the firewall | Blocked | [`87_3c`](87_3c_mobius_blocked_from_kali.png) |
| Dashboard login, 8 tries with no valid CSRF token | 403 every time, 8 R4 warnings | Blocked | [`87_3d`](87_3d_dashboard_login_403.png), [alert](87_3d_soc_alert_x8.png) |
| Guess the SSH password | Password login is not supported | Blocked | [`87_3e`](87_3e_ssh_no_password_login.png) |
| Stolen Node 2 key, fake value on the Node 2 topic | Accepted, with no alert | **Gap** | [`87_4a`](87_4a_fake_value_sensor02_GAP.png) |
| Open Node-RED pages with no login | 401 on all three, R4 warning | Blocked | [`87_5a`](87_5a_nodered_401.png), [alert](87_5a_soc_alert.png) |
| 20 fast connections | Burst alert. This shows detection, not protection from a large attack | Detected | [`87_6a`](87_6a_20_connections.png), [alert](87_6a_soc_burst_alert.png) |

**Open point:** Node 2 has no value or message number check. An attacker needs a valid Node 2 key, which we can revoke
([revocation drill](../stage_12/12-revocation-drill-m11.md)).
