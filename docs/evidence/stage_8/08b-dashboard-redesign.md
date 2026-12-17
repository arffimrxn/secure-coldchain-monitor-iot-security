# Stage 8b — Dashboard Redesign (Smart Fridge Monitor + SOC)

**Goal:** Upgrade the Stage 8 Node-RED dashboard so clinic staff can trust what they see: live sensor health, live door and power-cut timers, 24 h history, a saved event log with CSV export, and alert acknowledgement. MQTT topics and the remote command path from [`08-dashboards-cmd.md`](08-dashboards-cmd.md) are unchanged.

> The **security alert rules** (R1/R2/R3, control `M10`) built on top of this dashboard are written up in Stage 12: [`../stage_12/12-soc-dashboard-m10.md`](../stage_12/12-soc-dashboard-m10.md).
>
> **Later version:** 60-30-10 colour system, system diagram, centre system-flow view and SOC threat map: [`08c-dashboard-colour-redesign.md`](08c-dashboard-colour-redesign.md).

**Date tested:** 27 Nov 2026 · **Node-RED** 5.0.10 · **node-red-dashboard** 3.6.6 · **Flow:** [`gateway/dashboard.json`](../../../gateway/dashboard.json) · merged in PR #3 and PR #4

---

## 1. Changes

| Commit | Change |
| :--- | :--- |
| `febfa56` | Alert thresholds in one **Alert Config** node mirroring firmware `BENCH_TIMING`; freeze alert < 2 °C; temperature alerts no longer hidden behind "door open"; live door-open and power-cut timers; **watchdog** (STALE 15 s / OFFLINE 30 s, `SR-14`); retained/malformed telemetry handled |
| `682ee8a` | Event log saved in the `file` context store with full dates (90 days / 1000 rows, `M12`); severity filter; **CSV export** of events and of a 24 h fridge temperature log |
| `12cb802`, `ac1f8f9`, `499b363` | Visual redesign: **System Overview** diagram (fridge door, mains power, Pi gateway, links coloured by health), temperature card with safe band, 24 h fridge and power-cut KPIs, SOC 24 h summary |
| `effad30` | **ACK** button per alert and "Ack all"; *Unacknowledged* filter; acknowledgements written to the log as an audit row; `acknowledged` column in CSV |

> Requires `contextStorage` with a `file` (`localfilesystem`) store in `~/.node-red/settings.js` on the Pi — see [`gateway/README.md`](../../../gateway/README.md).

---

## 2. Tests

| # | Test | Type | Expected | Result |
| :--- | :--- | :--- | :--- | :--- |
| D1 | Broker holds retained telemetry from 26 Nov (`54_`) | Negative / before-after | Replayed message ignored, not shown as live; WARN logged | ✅ `Ignored RETAINED telemetry (seq=28)` and `(seq=3)` at 17:09:51 |
| D2 | Clear retained messages with `mosquitto_pub -r -n` (`55_`) | Fix | No retained telemetry left | ✅ `--retained-only` returns nothing |
| D3 | Both ESP32s powered off | Positive (watchdog) | Both nodes STALE then OFFLINE, banners red, overview links broken | ✅ 17:41:55, both `OFFLINE` |
| D4 | Export events CSV with filter = WARN (no WARN events) | Negative | Header-only file | ✅ `time_local,severity,source,event` only |
| D5 | Export events CSV, all severities | Positive | Dated rows | ✅ e.g. `2026-11-27 17:41:55,CRITICAL,watchdog,Node 2 OFFLINE…` |
| D6 | Fridge temperature Export CSV | Positive | 1 sample/min with date, temp, door, alarm, seq | ✅ `2026-11-27 18:11:21,5,CLOSED,NONE,9001` (`57_`) |
| D7 | CSV cell `=HYPERLINK("http://evil")` | Negative (CSV injection) | Exported as text, not a formula | ✅ `'=HYPERLINK(...)` |
| D8 | Events older than 90 days / more than 1000 rows | Retention (`M12`) | Pruned | ✅ Logic test |
| D9 | ACK one alert, then *Ack all* | Positive | Alert marked acknowledged; INFO audit row logged; unknown ids rejected | ✅ Logic test |

---

## 3. Before vs. After

| Before (Stage 8) | After (Stage 8b) |
| :--- | :--- |
| Dashboard showed **yesterday's reading as live** (`21.81 °C`, "DOOR OPEN (0 s)", seq #3) after both sensors had stopped — no staleness detection (`53_`) | Watchdog marks nodes STALE (15 s) / OFFLINE (30 s); reading blanks to `--.-` with "last X °C at hh:mm" |
| Stage 8 test 4 logged `Replay or duplicate seq detected (176 <= 176)`; on this Pi the same appeared as `(28 <= 28)` — caused by a **retained** message the broker replayed on every reconnect (`54_`) | Retained telemetry is detected, ignored and logged as WARN; the stale retained messages were cleared (`55_`) |
| 12 events in memory, time only, lost on restart | 90-day saved log with dates, filter, ACK and CSV export |
| Door timer frozen between messages; temperature warning hidden while door open; no freeze alert | Live door/power-cut timers; temperature alerts take priority; freeze-risk alert < 2 °C |

---

## 4. 📸 Evidence

| File | Shows |
| :--- | :--- |
| `53_dashboard_before.png` | Stage 8 dashboard showing stale data as live (before) |
| `54_retained_stale_telemetry.png` | `mosquitto_sub --retained-only` showing 26 Nov telemetry still retained on the broker |
| `55_retained_cleared.png` | Retained messages cleared (`-r -n`), no live traffic while sensors were off |
| `56_dashboard_coldchain_after.png` | Redesigned Smart Fridge Monitor: System Overview, temperature card ("last 5.0 °C at 6:11:23 PM"), trend chart, 24 h KPIs — sensors offline at the time |
| `57_fridge_temperature_export.csv` | Fridge **Export CSV** — one sample from the Stage 12 R3 test message (test data, not a real fridge reading) |

![Before: Stage 8 dashboard showing stale data](53_dashboard_before.png)

![Retained telemetry on the broker](54_retained_stale_telemetry.png)

![Retained messages cleared](55_retained_cleared.png)

![Smart Fridge Monitor after redesign](56_dashboard_coldchain_after.png)

---

## 5. Limitations

- ESP32s were offline during the screenshots, so the online / SAFE / door-open / power-cut views still need a screenshot with real sensors.
- `56_` shows the Tailscale IP in the address bar.
- No dashboard login yet — `httpNodeAuth` / `adminAuth` are Stage 10 (`M6`).
- Still plaintext `1883`; the dashboard moves to mTLS `8883` in Stage 9 Task 9.6.

## 6. Result

- [x] Stage 8b: dashboard shows real sensor health, live timers, 24 h history, saved event log with CSV export and alert ACK.
