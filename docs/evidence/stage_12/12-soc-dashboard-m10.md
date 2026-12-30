# Stage 12 — 2-Layer Security Monitoring Dashboard (`M10`)

**Goal:** Upgrade the Node-RED **Security Ops (SOC)** dashboard to monitor **≥ 2 architectural layers** with **≥ 3 alert rules**, including **≥ 1 statistical rule**, each firing in **< 60 s**. The dashboard redesign these rules run on (watchdog, timers, saved log, CSV export, ACK) is in Stage 8b: [`../stage_8/08b-dashboard-redesign.md`](../stage_8/08b-dashboard-redesign.md).

> **Scope of this write-up:** `M10` (Node-RED rules). Rule R2 was first exercised by publishing the `logshipper` JSON format to `secmon/gateway/alerts` by hand (below). Since 15 Dec 2026 the real [`logshipper.py`](../../../gateway/logshipper.py) runs as a service on the Pi and sends TLS, SSH and fail2ban events (Stage 9/10 evidence). The revocation drill `M11` is in [`12-revocation-drill-m11.md`](12-revocation-drill-m11.md).

**Date tested:** 27 Nov 2026 · **Node-RED** 5.0.10 · **node-red-dashboard** 3.6.6 · **Branch:** `dashboard/redesign` · **Flow:** [`gateway/dashboard.json`](../../../gateway/dashboard.json)

---

## 1. Detection rules (`M10`)

| Rule | Layer | Source topic | Fires on | Severity | Time to alert |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **R1 Device integrity** | 1 — Device | `campus/+/telemetry` | `seq` replay (`seq <= last`) or gap (`seq > last + 1`); implausible/spoofed temperature (`< -20` / `> 60 °C`, or `fake:true`); malformed JSON; **retained** (replayed) telemetry; LWT offline; **watchdog** STALE after 15 s / OFFLINE after 30 s of silence (`SR-14`) | WARN / CRITICAL | On the message; watchdog 15 s / 30 s |
| **R2 Gateway auth / ACL / SSH** | 2 — Gateway | `secmon/#` | Any alert from `logshipper.py` (TLS handshake failure, ACL denial, SSH failed login); **burst** CRITICAL when 3 alerts arrive within 60 s | mapped from `severity` (HIGH → CRITICAL, MEDIUM → WARN, LOW → INFO) | On the message |
| **R3 Statistical anomaly** | 1 — Device | `campus/+/telemetry` | **(a) Message flood:** > 6 messages from one sensor in a sliding 10 s window (baseline ≈ 2, firmware publishes every 5 s). **(b) Temperature z-score:** `|temp − mean₁₀| > 3 × max(σ₁₀, 0.2 °C)` over the previous 10 readings | CRITICAL / WARN | On the message |

**How it is wired:** each rule is its own Node-RED function node and sends `{sev, src, rule, text}` events to a single **Event Log** node. The Event Log saves events in the `file` context store (90-day / 1000-row retention, survives restarts) and feeds the SOC tab:
- an **event feed** with an `R1`/`R2`/`R3` chip on each row, a severity filter and **Export CSV**;
- a **24 h summary** with critical/warning/info counts and, for each rule, its 24 h count and last fire time.

```
campus/sensor01/telemetry ─┬─► Process Node 1 ──► R1 checks ─────────┐
                           ├─► R3a Message flood ──────────────────────┤
                           │        └─► temp ──► R3b Z-score ──────────┤
campus/sensor02/telemetry ─┼─► Process Node 2 ──► R1 checks ─────────┤──► Event Log ──► SOC feed + 24 h summary
                           └─► R3a Message flood ──────────────────────┤      (file store, 90 days)
1 s tick ──► Render Fridge / Power ──► R1 watchdog (STALE / OFFLINE) ──┤
secmon/# ──► R2 Gateway alerts (+ burst) ──────────────────────────────┘
```

**Design decisions**
- **Z-score uses σ as a floor, not a gate.** The handoff example only checks when `σ > 0.2`. A steady fridge has σ ≈ 0, so that version would *miss* a sudden spoofed jump. Using `max(σ, 0.2 °C)` ignores tiny sensor noise but still catches real jumps.
- **`secmon/#` payloads are untrusted.** R2 parses them defensively, keeps only known fields, caps text at 160 characters and strips line breaks, so a forged alert cannot break the feed.
- **CSV export is injection-safe.** Event text can contain attacker-controlled data (e.g. a malformed payload snippet). Cells starting with `=`, `+`, `-` or `@` get a `'` prefix so a spreadsheet will not run them as formulas (OWASP CSV injection).
- **Least privilege kept.** The dashboard only reads `campus/+/telemetry` and `secmon/#` and only writes `campus/sensor01/cmd`, so it already fits the Stage 9 ACL for user `dashboard`. No telemetry or command topics changed.

---

## 2. Change

| Commit | Change |
| :--- | :--- |
| `f1f537c` | **R1 tags, R2 `secmon/#` rule with burst, R3 message-flood + z-score rules**, rule chips, rule column in CSV, per-rule summary |

Earlier dashboard commits (`febfa56` … `499b363`, `effad30`) are listed in [Stage 8b](../stage_8/08b-dashboard-redesign.md#1-changes).

---

## 3. Tests

### 3.1 Live tests on the Raspberry Pi (27 Nov 2026)

Commands run on the Pi (`91a_rule_trigger_commands.png`):

```bash
# R2 — three gateway alerts within 60 s
for i in 1 2 3; do mosquitto_pub -h localhost -t secmon/gateway/alerts \
  -m '{"layer":"gateway","rule":"ssh_failed_login","severity":"HIGH","msg":"Failed password for root (test)"}'; done

# R3 — 8 telemetry messages in ~2 s
for i in $(seq 1 8); do mosquitto_pub -h localhost -t campus/sensor01/telemetry \
  -m "{\"device\":\"sensor01\",\"seq\":$((9000+i)),\"temp\":5.0,\"door\":\"closed\",\"door_open_s\":0,\"alarm\":\"NONE\"}"; sleep 0.25; done
```

Events recorded by the dashboard (read back from the Event Log):

| Time | Sev | Rule | Source | Event | Delay after trigger |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 18:11:00 | CRITICAL | R2 | gateway | `ssh_failed_login: Failed password for root (test) [secmon/gateway/alerts]` ×3 | same second |
| 18:11:00 | CRITICAL | R2 | gateway | `Burst: 3 gateway security alerts within 60 s (possible brute force / scan)` | same second |
| 18:11:21 | INFO | R1 | watchdog | `Node 1 back online` | — |
| 18:11:23 | CRITICAL | R3 | sensor01 | `Message flood: 7 messages in 10 s (baseline ~2, limit 6)` | ≈ 2 s |
| 18:11:38 | WARN | R1 | watchdog | `Node 1 telemetry STALE: no message for 15 s` | 15 s |
| 18:11:53 | CRITICAL | R1 | watchdog | `Node 1 OFFLINE: no message for 30 s` | 30 s |

| # | Test | Type | Expected | Result |
| :--- | :--- | :--- | :--- | :--- |
| L1 | 3 × `ssh_failed_login` on `secmon/gateway/alerts` | Positive (R2, Layer 2) | 3 CRITICAL + 1 Burst in the SOC feed within 60 s | ✅ All 4 at 18:11:00 |
| L2 | 8 telemetry messages in ~2 s | Positive (R3a, statistical) | One CRITICAL message-flood alert within 60 s | ✅ 18:11:23, ≈ 2 s after the first message |
| L3 | Sensor silent after L2 | Positive (R1 watchdog, `SR-14`) | STALE at 15 s, OFFLINE at 30 s | ✅ 18:11:38 / 18:11:53 |
| L4 | Both ESP32s powered off | Positive (R1 watchdog) | Both nodes flagged OFFLINE, banners red, overview links broken | ✅ 17:41:55, both `OFFLINE` |
| L5 | Broker holds retained telemetry from 26 Nov ([`../stage_8/54_`](../stage_8/54_retained_stale_telemetry.png)) | Negative / before-after (R1) | Replayed message ignored, not shown as live; WARN logged | ✅ `Ignored RETAINED telemetry (seq=28)` and `(seq=3)` at 17:09:51 |

### 3.2 Logic tests (Node.js harness, real function code from `dashboard.json`)

The function nodes were run with a simulated clock and messages; all assertions passed.

| # | Test | Type | Result |
| :--- | :--- | :--- | :--- |
| U1 | Normal 5 s cadence for 150 s | Negative (R3a) | ✅ No flood alert |
| U2 | 7 messages in 3.5 s → alert; more messages within 60 s | Positive + cooldown (R3a) | ✅ One alert; fires again only after 60 s cooldown |
| U3 | Separate windows per sensor | Negative (R3a) | ✅ `sensor02` traffic does not count toward `sensor01` |
| U4 | Readings 4.9–5.1 °C, then 5.4 °C | Negative (R3b) | ✅ No alert (within 3 × 0.2 °C floor) |
| U5 | Then 14.2 °C | Positive (R3b) | ✅ `Temperature anomaly: 14.20 °C vs rolling mean 5.0x °C` |
| U6 | 500-character `secmon` message with a newline | Negative / robustness (R2) | ✅ Clipped, newline removed |
| U7 | Retained `secmon` message | Negative (R2) | ✅ Ignored |
| U8 | Plain-text (non-JSON) `secmon` message | Robustness (R2) | ✅ Logged as WARN |
| U9 | Malformed telemetry `{bad` | Robustness (R1) | ✅ Logged `Malformed telemetry dropped`, no crash |
| U10 | Replayed `seq` | Positive (R1) | ✅ Tagged R1; operational alarms (door/temp) not tagged |
| U11 | CSV cell `=HYPERLINK("http://evil")` | Negative (CSV injection) | ✅ Exported as `'=HYPERLINK(...)` |
| U12 | Events older than 90 days / more than 1000 rows | Retention (`M12`) | ✅ Pruned |

---

## 4. Before vs. After

| Before (Stage 8) | After (Stage 12) |
| :--- | :--- |
| Single Layer 1 source; checks not labelled | 2 layers, 3 labelled rules (R1/R2/R3) incl. statistical, each with a 24 h count in the SOC summary |

Dashboard before/after screenshots (stale data, retained messages, redesign) are in [Stage 8b](../stage_8/08b-dashboard-redesign.md#3-before-vs-after).

---

## 5. 📸 Evidence

| File | Shows | Status |
| :--- | :--- | :--- |
| `91a_rule_trigger_commands.png` | R2 and R3 trigger commands run on the Pi | ✅ Added |
| **`91_soc_2layers_3alerts.png`** | **SOC tab after the live test: R1/R2/R3 chips in the feed; rule summary R1 = 3, R2 = 4, R3 = 1; 8 critical / 1 warning / 1 info in 24 h** (`M10` main evidence) | ✅ Added |
| [`94_soc_live_real_nodes.png`](94_soc_live_real_nodes.png) | SOC page on the Pi with both real nodes online, 23 Dec 2026 | ✅ Added |
| [`95_soc_event_log_live.png`](95_soc_event_log_live.png) | Live event log from the real nodes, 23 Dec 2026 | ✅ Added |

![R2 and R3 trigger commands](91a_rule_trigger_commands.png)

![SOC: 2 layers, 3 rules](91_soc_2layers_3alerts.png)

---

## 6. Limitations & follow-ups

- **R2 source:** tested with manual `mosquitto_pub` in the `logshipper.py` JSON format. Re-capture with real Mosquitto/SSH failures once Person 1's `logshipper.py` runs (`90_`).
- **Test data reached Mobius:** if `bridge.py` was running, the 8 R3 test readings (seq 9001–9008, 5.0 °C) were forwarded to Mobius.
- **Still on plaintext 1883:** the dashboard switches to mTLS `8883` with `dashboard.crt` in Stage 9 Task 9.6; the rule commands then need the TLS options.
- **No dashboard login yet:** `httpNodeAuth` / `adminAuth` are part of Stage 10 RBAC (`M6`).
- **Timings:** rules were tested with `BENCH_TIMING 1` (28 °C / 10 s, door 15 s). Switch the **Alert Config** node together with the firmware for clinic timings.

---

## 7. Result

- [x] **≥ 2 layers:** Layer 1 device telemetry (`campus/+/telemetry`) + Layer 2 gateway alerts (`secmon/#`)
- [x] **≥ 3 alert rules:** R1 device integrity, R2 gateway auth/ACL/SSH, R3 statistical anomaly
- [x] **≥ 1 statistical rule:** R3 message-flood (sliding window) + temperature z-score
- [x] **All fire < 60 s:** R2 same second, R3 ≈ 2 s, R1 watchdog 15 s / 30 s (live test 27 Nov 2026)
- [x] Main screenshot `91_soc_2layers_3alerts.png` added

**Next:** Person 1 — `logshipper.py` (`90_`) and revocation drill (`M11`, `92_`); Person 2 — Stage 9 Task 9.6 (dashboard on `8883`).
