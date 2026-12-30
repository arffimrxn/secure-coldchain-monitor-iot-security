# Stage 8c — Dashboard v3: 60-30-10 Colour System, System Diagram and Centre System-Flow View

**Goal:** Make the Node-RED dashboard easy to read at a glance. The page should show how the system works (sensor nodes → gateway → alerts) and what the system already does (watchdog, mTLS identities, R1–R4 rules, attacker IPs, audit chain). No security logic changes.

**Date tested:** 17 Dec 2026 · **Node-RED** 5 · **node-red-dashboard** 3.6.6 · **Flow:** [`gateway/dashboard.json`](../../../gateway/dashboard.json) · builds on [`08b-dashboard-redesign.md`](08b-dashboard-redesign.md) and the Stage 10 login ([`../stage_10/10-gateway-hardening.md`](../stage_10/10-gateway-hardening.md))

> **How these screenshots were made:** the Pi was switched off, so the flow ran on a laptop. The setup was:
>
> - Node-RED with the same `nodered_auth.js` login module.
> - A laptop-only Mosquitto broker on `127.0.0.1`.
> - A script that publishes **simulated** telemetry and gateway alerts.
>
> Only the broker address differs from the Pi flow. Retake `58a`–`59b` on the Pi after deploying (section 5).

---

## 1. Design rules

### 60-30-10 colour split (dark mode)

| Share | Role | Colour | Used for |
| :--- | :--- | :--- | :--- |
| **60 %** | Canvas | `#0F172A` | Page background, top bar edge |
| **30 %** | Structure | `#1E293B` cards · `#334155` borders · `#E2E8F0` text · `#94A3B8` labels | Every card, list, table and label |
| **10 %** | Accent | `#0284C7` (lines, active tab) · `#38BDF8` (accent text) · `#0369A1` (filled buttons) | Main buttons, the active tab or filter, key icons, live data lines and the moving flow arrows. Nothing else uses it |
| Alerts only | Warning / critical | Amber `#F59E0B` · red `#EF4444` (text `#F87171`) | Shown **only** when something is wrong: card border, value colour, status pill, toast |

When everything is normal the page is grey-blue with a few blue live details. Amber or red therefore always means "look here".

### Contrast (WCAG 2.1 AA)

Contrast ratios were measured with the WCAG formula. AA needs 4.5 : 1 for normal text and 3 : 1 for large text and graphics.

| Pair | Ratio | Use |
| :--- | :--- | :--- |
| `#E2E8F0` on `#1E293B` | 11.9 : 1 | Body text on cards |
| `#94A3B8` on `#1E293B` | 5.7 : 1 | Labels and units |
| `#38BDF8` on `#1E293B` | 6.8 : 1 | Accent text (links, LIVE chip, active filter) |
| `#0284C7` on `#1E293B` | 3.6 : 1 | Lines, arrows, icons only (graphics, not text) |
| White on `#0369A1` | 5.9 : 1 | Filled main buttons |
| `#F59E0B` on `#1E293B` | 6.8 : 1 | Warning text |
| `#F87171` on `#1E293B` | 5.3 : 1 | Critical text (`#EF4444` is used only for borders and shapes: 3.9 : 1) |
| White on `#B91C1C` | 6.5 : 1 | Critical pop-up |

Colour is never the only signal. Each state also has a word ("Open", "Cut", "CRITICAL"), an icon and a pill.

### Type and spacing

- **Sans-serif** (Inter / Segoe UI) for labels and titles.
- **Monospace** (JetBrains Mono / Cascadia Mono / Consolas) for every number, time, certificate name and log line, so values line up and do not jump while they update.
- Big values: 28–40 px. Labels: small caps, 11 px.
- Cards: 16–20 px padding, 1 px `#334155` border, 12 px radius, no glow or gradient.
- Icons: Font Awesome 4.7, which already ships with the dashboard. No emoji in the interface.

---

## 2. Layout

### Clinic tab (Smart Fridge Monitor)

```
┌──────────────── summary bar (docked at the top) ────────────────┐
│ Nodes online · Open alerts · In safe range 24 h · Power cuts 24 h · Last reading │
└──────────────────────────────────────────────────────────────────┘
┌──────────────── System diagram (pictures of the devices) ──────┐
│ [fridge]─ ─ ─┐                     ┌─ ─ ─ [Mobius cloud]          │
│              ├─▶ [Pi 4 board 2/2] ─┤                              │
│ [power ⚡]─ ─┘                     └─ ─ ─ [clinic dashboard]      │
└──────────────────────────────────────────────────────────────────┘
┌──────────────── Live system flow (centre hero) ─────────────────┐
│ 1 SENSOR NODES          2 GATEWAY              3 LIVE STATUS     │
│ ┌ Node 1 · Fridge ┐                                             │
│ │ 25.6 °C  Closed │ ─┐   ┌ Pi 4 gateway ┐   ┌ System status ┐   │
│ └─────────────────┘  ├─▶ │ 2/2 connected│ ─▶ │ NORMAL        │   │
│ ┌ Node 2 · Power ─┐  │   │ Broker · TLS │    │ open alerts   │   │
│ │ On     25 s up  │ ─┘   │ Rules · Audit│    │ last 3 alerts │   │
│ └─────────────────┘      └──────────────┘    └───────────────┘   │
└──────────────────────────────────────────────────────────────────┘
┌ Fridge temperature (15 min chart + 24 h stats) ┐ ┌ Mains power (timeline) ┐
```

- **System diagram:** a drawing of the real setup, read left to right:
  - **Node 1:** a fridge showing the live temperature. Its door swings open (amber) when the reed switch reports OPEN. The outline turns amber or red on a problem.
  - **Node 2:** a power symbol. The bolt is blue on mains and red during a cut.
  - **Pi 4 gateway:** a board drawing with "2/2 nodes live" and blinking LEDs while data arrives.
  - **Mobius cloud** (oneM2M, MySQL) and the **clinic dashboard**.
  - Beside each node: status (for example `ONLINE · DOOR OPEN 0:06`, `POWER CUT · 0:05`, `OFFLINE · LWT`), certificate name, sequence number and data age.
  - **Links:** moving blue dashes = live data, amber = stale, red dots = offline, grey dots = no data yet. The Mobius link is drawn as a plain grey dashed line, because the dashboard cannot see whether the bridge delivered.
  - On a phone the drawing keeps its size and scrolls sideways inside its card.
- **Centre hero:** the data path reads left to right in three numbered stages.
  - **Stage 1, sensor nodes.** Each ESP32 node has one large value:
    - Node 1: temperature, with a safe-range bar and a marker. Door Open/Closed, with a bar that fills towards the 15 s door alarm.
    - Node 2: mains On/Cut, plus an uptime or "cut for" timer.
    - Footer: certificate name (`CN=sensor01 · mTLS`), sequence number and data age.
  - **Stage 2, gateway (Pi 4).** Nodes connected (2/2), broker, transport (TLS, mutual certificates), rules R1–R4, Mobius/MySQL cloud, SHA-256 audit chain.
  - **Stage 3, live status and alerts.**
    - One overall state: NORMAL, WARNING, CRITICAL or WAITING.
    - A short sentence explaining the state, plus an "Also: …" line when a second problem is active.
    - Open alert count and the 3 latest alerts.
    - Link to the security log.
- **Connecting lines:** dashed `#0284C7` arrows move while data flows. A line turns amber when its node is stale and grey when the node is offline. Below 900 px width the flow stacks top to bottom with down arrows.
- **Warnings on the cards:** a problem only changes the card that has it. Examples: Node 1 gets a red border and a red temperature when over 28 °C. Its door value turns amber while open. Node 2 turns red during a power cut.
- **Detail cards under the hero:**
  - **Fridge temperature:** a 15 min chart with the safe band shaded and the line red outside the limits; 24 h stats (now / min / max / avg / minutes out of range); CSV export.
  - **Mains power:** 15 min / 1 h / 24 h switch; cuts, total off time, longest cut; on/cut timeline; off time per hour.

### SOC tab

Same colour system:

- **System & threat map** (top, full width): the same diagram, plus:
  - **Untrusted network:** the top 3 source IPs of warning/critical events in the last 24 h, with their counts. Each has a dashed line into a shield on the gateway (red if the IP caused a critical event, amber otherwise).
  - **Rule counts (24 h)** on the part each rule watches: R1 device integrity on Node 2, R3 anomaly on Node 1, R2 gateway watch on the gateway, R4 app audit on the SOC console.

- **Alarm control:** red outline "Trigger breach" button and blue "Clear breach" button. Both show a **SOC only** lock for clinic staff.
- Severity donut, rule cards R1–R4 and latest event.
- **Threat overview:** events per minute (30 min) and top source IPs.
- **Security log:**
  - Row edge colour shows severity (red / amber / slate).
  - Filters for severity and rule (R1–R4), plus a search box.
  - Audit-chain badge, plus Verify chain / ACK all / Export CSV buttons (SOC/admin only).

---

## 3. What changed

| Area | Before (8b) | After |
| :--- | :--- | :--- |
| Colour | Navy cards with green and status colours everywhere | Strict 60-30-10: neutral canvas and cards, one blue accent, amber/red only for problems |
| Clinic layout | Separate fridge, power and overview groups | One centred group: summary bar → **system diagram** → **system-flow hero** → two detail cards |
| System picture | Static diagram (fridge, power, Pi) in a side group | Redrawn **system diagram** on the clinic tab and a **system & threat map** on the SOC tab: live link states, Mobius cloud, dashboard, and (SOC) attacker IPs plus R1–R4 counts |
| Overall status | Two banners (fridge, power) | One **System status** card that combines both, with an "Also: …" line |
| Top bar | Title only | LIVE / DEGRADED / NO DATA chip (from the node watchdog), `MQTTS 8883 · mTLS` chip, clock, alert bell (sound and desktop notice for CRITICAL, off until clicked), role pill and Sign Out |
| Charts | Stock `ui_chart` (0–40 °C, line looked flat) | Custom SVG: auto-zoom, safe band, limit lines, line red outside the limits |
| Power | 0/1 line chart | On/cut timeline and off-time bars for 15 min, 1 h or 24 h |
| SOC | Two stock buttons, plain list | RBAC-aware buttons, donut, rule cards, threat overview, filterable log with audit badge |
| Pop-ups | RBAC toast only | **Critical alert toast** on every tab, limited to one per 20 s ("+N more"); an over-temperature alarm is now logged as CRITICAL, so it pops up too (the door alarm stays an amber warning) |
| Login page | Navy card with green glow, its own colours | Same 60-30-10 tokens as the dashboard: two-column panel (system picture and features on the left, form on the right), icons in the fields, blue "signed out" notice, red error, grey locked button with countdown; stacks on a phone |
| Scrollbars | Default grey bars with arrows on the page and on card edges (summary bar, threat overview) | One slim blue rounded style everywhere, no arrow buttons; a bar appears only where content really scrolls (page, security log, diagram on a phone) |

**Unchanged:**

- MQTT topics, ACL, broker/TLS configuration.
- R1–R4 detection logic, RBAC Command Guard, Event Log RBAC (ACK / export).
- CSV export and its formula-injection guard.
- The login module logic: sessions, scrypt hashes, CSRF token, lockout (5 failures → 60 s), audit log. Only the HTML and CSS of the login page (`renderLoginPage` in `gateway/nodered_auth.js`) changed; every form field name and id is the same.

The server still decides every command. The lock icon is only a hint: a clinic press is still blocked and logged (test D6).

### Flow changes (for reviewers)

- **Removed:** `Fridge Banner`, `Power Banner`, `Fridge Panel` widgets, the old `grp-clinic-fridge` and `grp-clinic-power` groups, both stock charts and both `ui_button`s. The Process Node 2 output 1 is now unwired; its comment says so.
- **Clinic group:** one group `Smart Fridge Monitor` (width 21) with five templates:
  - `Summary Bar`
  - `System Diagram (clinic)`
  - `Live System Flow (centre hero)`
  - `Fridge detail`
  - `Power detail`
- **SOC tab:** new group `System & Threat Map` (width 21, top of the tab) with `System & Threat Map (SOC)`. The other SOC groups move down one place. Both diagram widgets are built from the same template file; a build flag switches the SOC extras on.
- **Render functions:**
  - Node 1 now sends `{topic:'fridge'}` and Node 2 sends `{topic:'power'}`.
  - Both carry a `level` field (`ok` / `warn` / `crit` / `idle`) instead of colour values, so all colours live in one stylesheet.
  - Node 2 also tracks `onSince` for the uptime timer.
  - The node health message (sent to both diagrams) now carries the fridge safe range (`low`, `high`).
- **Event Log summary:** adds `unackedCrit` and `recent` (latest 3 non-INFO events in 24 h). It still sends `topIps` and `perMin` to the threat overview.
- **24 h log outputs:** renamed to the topics `fridgeStats` and `powerStats`, so each card only reacts to its own data.
- **Scrollbars:** one shared style in the head stylesheet (slim blue thumb, dark track, no arrow buttons) covers the page and every card. The summary bar card has the class `cc-flush` (no padding, no scrolling); below 1200 px its tiles wrap instead of scrolling. On a phone the threat overview stacks (chart, then the top 2 IPs) so nothing scrolls inside the card.
- **New functions:**
  - `Temp Trend Buffer (15 min)`
  - `Critical Alert Notifier (rate-limited)`, which feeds `Critical Alert Toast`

---

## 4. Tests (laptop preview, 17 Dec 2026)

| # | Test | Expected | Result |
| :--- | :--- | :--- | :--- |
| D1 | Normal data, 1280 × 800, admin (`58a`) | Page is neutral with blue live details only; status NORMAL "All systems normal"; arrows moving; Node 2 mains bar full | ✅ |
| D2 | Door open, then > 28 °C (`58b`) | Node 1 red border and red temperature (`28.4 °C`), door value and bar amber with "alarm at 0:15"; status CRITICAL "Over-temperature alarm"; trend line red above the limit; alert added to the recent list | ✅ |
| D3 | Power cut with door open | Status CRITICAL "Power cut" with "Also: Door open"; Node 2 red border, "Cut" in red with timer; Node 1 amber | ✅ |
| D4 | Door closes / mains returns | Amber door bar and red mains bar clear on the next update (no leftover bars) | ✅ |
| D5 | SOC tab as admin (`59a`) | Breach / Clear buttons unlocked; audit badge "Audit chain intact · N entries"; Verify / ACK all / Export shown; full IP addresses visible | ✅ |
| D6 | Log in as `clinic`, press **Trigger breach** (`59b`) | Both buttons show **SOC only**; server denies ("Access denied: 'breach' requires SOC Operator or Admin role"); CRITICAL R4 row `RBAC denied: 'clinic' (clinic_viewer …) attempted 'breach'`; badge "Audit log: SOC / Admin only"; no ACK / Export / Verify buttons | ✅ |
| D7 | 1024 × 768 | Hero stays three columns; detail cards side by side; summary bar fits in one row without a scrollbar | ✅ |
| D8 | 375 × 812 phone (`58c`) | No sideways page scroll (page width = 375 px); flow stacks with down arrows; cards full width | ✅ |
| D9 | Browser console and Node-RED log | No new errors after the last build (only the laptop's TLS certificate path warning, which does not apply on the Pi) | ✅ |
| D10 | Build check | 44 nodes, 0 dangling wires, every function's wires match its outputs, no empty group; broker still `gw.grp3.lab:8883` with TLS | ✅ |
| D11 | System diagram, normal (`58a`) | Fridge, power, gateway, cloud and dashboard drawn; both node links moving blue; gateway "2/2 nodes live" | ✅ |
| D12 | Diagram during over-temperature + door open + power cut (`58b`) | Fridge outline and temperature red, door drawn open; power circle and bolt red, "POWER CUT · 0:06" | ✅ |
| D13 | SOC map as admin (`59a`) | Top 3 hostile IPs with counts and red lines into the gateway shield; R1–R4 counts match the rule cards | ✅ |
| D14 | SOC map at 1024 px and on a phone | 1024 px: map shrinks to the screen, no sideways page scroll, other SOC groups below it. Phone: page 375 px wide, diagram scrolls sideways inside its card | ✅ |
| D15 | Scrollbars at 1280, 1024 and 375 px, both tabs | Only the page, the security log and (phone) the diagram scroll, all with the slim blue bar. Summary bar and threat overview never scroll: all 6 IPs fit at 1280 px, 2 IPs on a phone; phone summary tiles wrap into two columns | ✅ |
| D16 | Login page, 1280 × 800 (`58d`) and after sign-out | Two-column panel in the dashboard colours; "You have been signed out safely." in blue; correct admin login lands on the dashboard | ✅ |
| D17 | Wrong password, then 5 failures (`58e`) | HTTP 401 with red "Invalid username or password."; 5th failure gives HTTP 429, "Too many failed attempts. Locked for 60 seconds." and a disabled "Locked (58s)" button counting down | ✅ |
| D18 | Login page on a 375 × 812 phone (`58f`) | Panel stacks (brand and diagram on top, form below), feature list hidden, no sideways scroll (page width 375 px) | ✅ |
| D19 | Over-temperature only (no power cut, no attack), signed in as `clinic` | Red pop-up "CRITICAL · Alarm — sensor01: Alarm activated: TEMP …" on the clinic screen; door alarm alone gives no pop-up | ✅ |

---

## 5. Screenshots

| File | Shows |
| :--- | :--- |
| [`58a_redesign_clinic_safe.png`](58a_redesign_clinic_safe.png) | Clinic tab, everything normal: system diagram on top, live system flow below (admin session) |
| [`58b_redesign_clinic_alarms.png`](58b_redesign_clinic_alarms.png) | Over-temperature + door open + power cut at once: diagram and hero both show it, CRITICAL status with "Also: Power cut" |
| [`58c_redesign_mobile.png`](58c_redesign_mobile.png) | Phone layout: summary tiles wrap into two columns, diagram scrolls sideways inside its card, cards stack |
| [`58d_login_desktop.png`](58d_login_desktop.png) | Login page on a laptop: system picture and features on the left, sign-in form on the right |
| [`58e_login_wrong_password.png`](58e_login_wrong_password.png) | Login page after a wrong password (red error) |
| [`58f_login_mobile.png`](58f_login_mobile.png) | Login page on a phone after signing out (blue notice) |
| [`58g_live_alert_demo.mp4`](58g_live_alert_demo.mp4) | Video of the alerts on a laptop preview with **simulated** sensor data |
| [`59a_redesign_soc_admin.png`](59a_redesign_soc_admin.png) | SOC tab as admin: system & threat map (top 3 hostile IPs, R1–R4 counts), alarm control, threat overview |
| [`59b_redesign_soc_clinic_rbac.png`](59b_redesign_soc_clinic_rbac.png) | SOC tab as clinic: locked buttons and "RBAC Denied" pop-up after pressing Trigger breach (denial logged as R4) |

---

## 6. Deploy on the Pi

1. Copy the new flow from the laptop:

   ```bash
   scp gateway/dashboard.json gateway/nodered_auth.js pi@100.71.50.103:/home/pi/
   ```

2. On the Pi:

   ```bash
   cp ~/.node-red/flows.json ~/.node-red/flows.json.bak-redesign
   cp ~/.node-red/nodered_auth.js ~/.node-red/nodered_auth.js.bak-redesign
   sudo systemctl stop nodered
   install -m 644 ~/dashboard.json ~/.node-red/flows.json
   install -m 644 ~/nodered_auth.js ~/.node-red/nodered_auth.js
   sudo systemctl start nodered
   ```

3. Check it: log in at `/ui/login`, then retake screenshots `58a`–`59b` with real sensor data.

To roll back, copy `flows.json.bak-redesign` and `nodered_auth.js.bak-redesign` back and restart.
