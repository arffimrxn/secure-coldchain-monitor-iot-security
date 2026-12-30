# Stage 12 — Threat model, monitoring & incident response

| Part | Control | Where |
| :--- | :--- | :--- |
| STRIDE threat model (29 threats), risk register, attack tree, RTM | `M9` | [`security/threat-model.md`](../security/threat-model.md) |
| SOC dashboard: 3 rules over 2 layers, statistical rule, < 60 s | `M10` | [`evidence/stage_12/12-soc-dashboard-m10.md`](evidence/stage_12/12-soc-dashboard-m10.md) |
| Incident playbook + device revocation drill | `M11` | [`security/incident-playbook.md`](../security/incident-playbook.md), [`evidence/stage_12/12-revocation-drill-m11.md`](evidence/stage_12/12-revocation-drill-m11.md) |
| Extra ACL checks for threats T6 / T17 (forged command, forged SOC alert) | `M3` | [`evidence/stage_12/93_acl_threat_checks.txt`](evidence/stage_12/93_acl_threat_checks.txt) |

## Result

- 29 threats: 19 mitigated, 9 partial, 1 open (T26, the dashboard still uses HTTP on the LAN).
- Every attack-tree path against the fridge alarm itself is blocked or alerts on the SOC tab within 60 s.
