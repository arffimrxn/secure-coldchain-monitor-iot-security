"use strict";
/**
 * Stage 10 (M6 RBAC) & Stage 12 (M10 / IAAA Accounting) — Node-RED Auth, RBAC & Hash-Chained Audit
 *
 * Aligns with:
 *   - MCMC MTSFB TC Gxxx:2026 Table 9 #3 (IAAA + RBAC), #6/#8 (no hardcoded defaults),
 *     #15 (Security audit), #17 (Integrity-protected security logging)
 *   - MCMC MTSFB TC G009:2024 Clauses 7.5.3, 8.1, 9.1
 *   - PDPA 2010 / M12 (90-day retention, no credentials logged)
 *
 * Features:
 *   - Custom dark-mode Login Page (/ui/login) matching the Cold-Chain Monitor palette
 *   - Per-user scrypt password verification (timing-safe) + bcrypt for Node-RED adminAuth
 *   - 3 least-privilege RBAC roles: admin, soc_operator, clinic_viewer
 *   - Brute-force rate limiting & temporary lockout (HTTP 429 + SOC burst alert)
 *   - Opaque HttpOnly + SameSite=Strict session cookies + CSRF token protection
 *   - Authenticated Socket.IO handshake (ui.ioMiddleware) with server-side socket->user binding
 *   - Append-only SHA-256 hash-chained audit.jsonl with live chain verification API
 *   - Node-RED audit log bridge (captures editor logins, failed logins, and flows.set config changes)
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const EventEmitter = require("events");
const querystring = require("querystring");

const SESSION_COOKIE = "cc_sid";
const CSRF_COOKIE = "cc_csrf";
const GENESIS_HASH = "0".repeat(64);
const KEEP_DAYS = 90;

const ROLES = {
    admin: {
        label: "Admin",
        editorPermissions: "*",
        canCommand: true,
        canAck: true,
        canVerifyAudit: true,
        canExportSoc: true
    },
    soc_operator: {
        label: "SOC Operator",
        editorPermissions: "read",
        canCommand: true,
        canAck: true,
        canVerifyAudit: true,
        canExportSoc: true
    },
    clinic_viewer: {
        label: "Clinic Staff",
        editorPermissions: null,
        canCommand: false,
        canAck: false,
        canVerifyAudit: false,
        canExportSoc: false
    }
};

function sanitizeText(val, maxLen) {
    return String(val === undefined || val === null ? "" : val)
        .replace(/[\r\n\t]+/g, " ")
        .trim()
        .slice(0, maxLen || 180);
}

function normalizeIp(raw) {
    if (!raw) return "unknown";
    let ip = String(raw).split(",")[0].trim();
    if (ip.startsWith("::ffff:")) ip = ip.slice(7);
    if (ip === "::1") ip = "127.0.0.1";
    return sanitizeText(ip, 64) || "unknown";
}

function getClientIp(req, trustProxy) {
    if (trustProxy) {
        const fwd = req.headers["x-real-ip"] || req.headers["x-forwarded-for"];
        if (fwd) return normalizeIp(fwd);
    }
    return normalizeIp(
        (req.socket && req.socket.remoteAddress) ||
        (req.connection && req.connection.remoteAddress) ||
        req.ip
    );
}

function parseCookies(header) {
    const out = {};
    if (!header || typeof header !== "string") return out;
    header.split(";").forEach((part) => {
        const idx = part.indexOf("=");
        if (idx === -1) return;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (!k) return;
        try {
            out[k] = decodeURIComponent(v);
        } catch (_) {
            out[k] = v;
        }
    });
    return out;
}

function safeEqual(a, b) {
    const ba = Buffer.from(String(a || ""), "utf8");
    const bb = Buffer.from(String(b || ""), "utf8");
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}

function hashPasswordScrypt(password) {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex");
    return `scrypt$${salt}$${derived}`;
}

function verifyPasswordScrypt(password, stored) {
    if (typeof stored !== "string" || !stored.startsWith("scrypt$")) return false;
    const parts = stored.split("$");
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    try {
        const actual = crypto.scryptSync(String(password), salt, 32, { N: 16384, r: 8, p: 1 });
        const expected = Buffer.from(expectedHex, "hex");
        if (actual.length !== expected.length) return false;
        return crypto.timingSafeEqual(actual, expected);
    } catch (_) {
        return false;
    }
}

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function canonicalAuditPayload(entry) {
    return JSON.stringify({
        seq: entry.seq,
        ts: entry.ts,
        iso: entry.iso,
        event: entry.event,
        severity: entry.severity,
        rule: entry.rule,
        layer: entry.layer,
        actor: entry.actor,
        role: entry.role,
        ip: entry.ip,
        detail: entry.detail,
        prev_hash: entry.prev_hash
    });
}

function computeEntryHash(entry) {
    return crypto.createHash("sha256").update(canonicalAuditPayload(entry), "utf8").digest("hex");
}

class AuditChain {
    constructor(filePath) {
        this.filePath = filePath;
        this.seq = 0;
        this.headHash = GENESIS_HASH;
        this._init();
    }

    _init() {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        if (!fs.existsSync(this.filePath)) return;
        const lines = fs.readFileSync(this.filePath, "utf8").split(/\r?\n/).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
            try {
                const parsed = JSON.parse(lines[i]);
                if (typeof parsed.seq === "number" && typeof parsed.hash === "string") {
                    this.seq = parsed.seq;
                    this.headHash = parsed.hash;
                    return;
                }
            } catch (_) {
                // Keep scanning; verify() will flag corruption explicitly.
            }
        }
    }

    append(fields) {
        const now = Date.now();
        const entry = {
            seq: ++this.seq,
            ts: now,
            iso: new Date(now).toISOString(),
            event: sanitizeText(fields.event || "security_event", 48),
            severity: sanitizeText(fields.severity || "INFO", 16).toUpperCase(),
            rule: sanitizeText(fields.rule || "R4", 8),
            layer: sanitizeText(fields.layer || "application", 24),
            actor: sanitizeText(fields.actor || "anonymous", 48),
            role: sanitizeText(fields.role || "none", 24),
            ip: normalizeIp(fields.ip || "local"),
            detail: sanitizeText(fields.detail || "", 240),
            prev_hash: this.headHash
        };
        entry.hash = computeEntryHash(entry);
        this.headHash = entry.hash;
        fs.appendFileSync(this.filePath, JSON.stringify(entry) + "\n", { encoding: "utf8", mode: 0o600 });
        return entry;
    }

    verify() {
        const checkedAt = Date.now();
        if (!fs.existsSync(this.filePath)) {
            return { valid: true, count: 0, headHash: GENESIS_HASH, firstBrokenSeq: null, checkedAt };
        }
        const raw = fs.readFileSync(this.filePath, "utf8").split(/\r?\n/).filter(Boolean);
        let expectedPrev = GENESIS_HASH;
        let lastHash = GENESIS_HASH;
        for (let i = 0; i < raw.length; i++) {
            let entry;
            try {
                entry = JSON.parse(raw[i]);
            } catch (_) {
                return { valid: false, count: raw.length, headHash: lastHash, firstBrokenSeq: i + 1, reason: "malformed_json", checkedAt };
            }
            if (entry.prev_hash !== expectedPrev) {
                return { valid: false, count: raw.length, headHash: lastHash, firstBrokenSeq: entry.seq || i + 1, reason: "broken_prev_hash", checkedAt };
            }
            const recomputed = computeEntryHash(entry);
            if (entry.hash !== recomputed) {
                return { valid: false, count: raw.length, headHash: lastHash, firstBrokenSeq: entry.seq || i + 1, reason: "hash_mismatch", checkedAt };
            }
            expectedPrev = entry.hash;
            lastHash = entry.hash;
        }
        return { valid: true, count: raw.length, headHash: lastHash, firstBrokenSeq: null, checkedAt };
    }

    recent(limit) {
        const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
        if (!fs.existsSync(this.filePath)) return [];
        const cutoff = Date.now() - KEEP_DAYS * 24 * 3600 * 1000;
        const lines = fs.readFileSync(this.filePath, "utf8").split(/\r?\n/).filter(Boolean);
        const out = [];
        for (let i = lines.length - 1; i >= 0 && out.length < max; i--) {
            try {
                const e = JSON.parse(lines[i]);
                if (e.ts >= cutoff) out.push(e);
            } catch (_) {}
        }
        return out;
    }
}

function readPostBody(req) {
    return new Promise((resolve) => {
        if (req.body && typeof req.body === "object" && Object.keys(req.body).length > 0) {
            return resolve(req.body);
        }
        if (!req.readable) return resolve({});
        let raw = "";
        let done = false;
        req.on("data", (chunk) => {
            if (done) return;
            raw += chunk.toString("utf8");
            if (raw.length > 8192) {
                done = true;
                resolve({});
            }
        });
        req.on("end", () => {
            if (done) return;
            done = true;
            const ct = String(req.headers["content-type"] || "").toLowerCase();
            if (ct.includes("application/json")) {
                try { return resolve(JSON.parse(raw)); } catch (_) { return resolve({}); }
            }
            return resolve(querystring.parse(raw));
        });
        req.on("error", () => {
            if (!done) { done = true; resolve({}); }
        });
    });
}

function setSecurityHeaders(res, noStore) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "geolocation=(), camera=(), microphone=()");
    if (noStore) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
        res.setHeader("Pragma", "no-cache");
    }
}

function cookieString(name, value, opts) {
    const parts = [`${name}=${encodeURIComponent(value)}`];
    parts.push(`Path=${opts.path || "/"}`);
    if (opts.httpOnly !== false) parts.push("HttpOnly");
    parts.push(`SameSite=${opts.sameSite || "Strict"}`);
    if (opts.secure) parts.push("Secure");
    if (typeof opts.maxAge === "number") parts.push(`Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`);
    return parts.join("; ");
}

function renderLoginPage({ csrfToken, errorMsg, lockoutSec, nextUrl, noticeMsg }) {
    const safeNext = (typeof nextUrl === "string" && nextUrl.startsWith("/ui") && !nextUrl.startsWith("//"))
        ? nextUrl : "/ui/";
    const errBlock = errorMsg
        ? `<div class="alert alert-err" role="alert">
             <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
             <span id="errText">${escapeHtml(errorMsg)}</span>
           </div>`
        : "";
    const noticeBlock = noticeMsg
        ? `<div class="alert alert-ok" role="status">${escapeHtml(noticeMsg)}</div>`
        : "";

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Sign In · Vaccine Cold-Chain Monitor (Group 3)</title>
<style>
  /* Same 60-30-10 tokens as the dashboard: neutral 60, surfaces 30, blue accent 10; amber/red only for problems */
  :root {
    --bg: #0F172A; --surface: #1E293B; --well: #162032; --line: #334155;
    --text: #E2E8F0; --strong: #F8FAFC; --muted: #94A3B8; --faint: #64748B;
    --accent: #0284C7; --accent-text: #38BDF8; --accent-fill: #0369A1; --accent-soft: rgba(2,132,199,.16);
    --warn: #F59E0B; --crit: #EF4444; --crit-text: #FCA5A5; --crit-soft: rgba(239,68,68,.13);
    --sans: Inter, "Segoe UI", Roboto, system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;
    --mono: "JetBrains Mono", "Cascadia Mono", "SF Mono", Consolas, "Roboto Mono", ui-monospace, monospace;
  }
  * { box-sizing: border-box; }
  html, body { min-height: 100%; margin: 0; }
  body {
    font-family: var(--sans); color: var(--text); line-height: 1.5;
    background: radial-gradient(720px 420px at 50% -12%, rgba(2,132,199,.14), transparent 70%), var(--bg);
    min-height: 100vh; display: flex; padding: 24px 16px;
  }
  .shell { width: 100%; max-width: 880px; margin: auto; }
  .panel {
    display: grid; grid-template-columns: 1fr 1fr;
    background: var(--surface); border: 1px solid var(--line); border-radius: 16px;
    overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,.45);
  }

  /* left: what this system is */
  .intro { background: var(--well); border-right: 1px solid var(--line); padding: 28px; display: flex; flex-direction: column; justify-content: center; gap: 24px; }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand-mark { width: 44px; height: 44px; border-radius: 12px; flex: none; display: grid; place-items: center;
    background: var(--accent-soft); border: 1px solid rgba(56,189,248,.35); color: var(--accent-text); }
  .brand h1 { margin: 0; font-size: 18px; font-weight: 700; color: var(--strong); letter-spacing: -.01em; }
  .brand p { margin: 2px 0 0; font-size: 12px; color: var(--muted); }
  .map { width: 100%; height: auto; display: block; }
  .map .box { fill: var(--surface); stroke: var(--line); stroke-width: 1.5; }
  .map .ic { fill: none; stroke: var(--accent-text); stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .map .lbl { fill: var(--muted); font: 600 9.5px var(--sans); letter-spacing: .5px; text-transform: uppercase; }
  .map .link { fill: none; stroke: var(--accent); stroke-width: 2; stroke-dasharray: 5 5; animation: flow 1.2s linear infinite; }
  .map .chip { fill: var(--bg); stroke: var(--line); }
  .map .chip-t { fill: var(--text); font: 600 9px var(--mono); }
  @keyframes flow { to { stroke-dashoffset: -20; } }
  .feats { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
  .feats li { display: flex; gap: 10px; align-items: flex-start; font-size: 13px; color: var(--text); }
  .feats li span { display: block; font-size: 12px; color: var(--muted); }
  .feats svg { flex: none; margin-top: 2px; color: var(--accent-text); }

  /* right: the form */
  .form-side { padding: 32px 30px; }
  .card-title { margin: 0 0 4px; font-size: 20px; font-weight: 700; color: var(--strong); }
  .card-sub { margin: 0 0 22px; font-size: 13px; color: var(--muted); }
  .alert { display: flex; align-items: flex-start; gap: 10px; border-radius: 10px; padding: 10px 12px; font-size: 13px; margin-bottom: 18px; }
  .alert svg { flex: none; margin-top: 2px; }
  .alert-err { background: var(--crit-soft); border: 1px solid rgba(239,68,68,.55); color: var(--crit-text); }
  .alert-ok { background: var(--accent-soft); border: 1px solid rgba(56,189,248,.45); color: #BAE6FD; }
  .field { margin-bottom: 16px; }
  label { display: block; font-size: 12px; font-weight: 600; color: var(--text); margin-bottom: 6px; letter-spacing: .02em; }
  .input-wrap { position: relative; }
  .input-wrap > svg { position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: var(--faint); pointer-events: none; }
  input[type="text"], input[type="password"] {
    width: 100%; background: var(--well); border: 1px solid var(--line); border-radius: 10px;
    color: var(--strong); font: 14px var(--sans); padding: 11px 12px 11px 38px; outline: none;
    transition: border-color .15s, box-shadow .15s;
  }
  input::placeholder { color: var(--faint); }
  #password { padding-right: 62px; }
  input:hover { border-color: #475569; }
  input:focus-visible { border-color: var(--accent-text); box-shadow: 0 0 0 3px rgba(56,189,248,.2); }
  .pw-toggle { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); background: transparent; border: 0;
    color: var(--muted); cursor: pointer; padding: 6px 9px; border-radius: 7px; font: 600 12px var(--sans); }
  .pw-toggle:hover { color: var(--strong); background: rgba(148,163,184,.12); }
  .pw-toggle:focus-visible { outline: 2px solid var(--accent-text); }
  .caps-hint { display: none; font-size: 12px; color: var(--warn); margin-top: 6px; }
  .btn { width: 100%; border: 0; border-radius: 10px; background: var(--accent-fill); color: #fff; font: 700 14px var(--sans);
    padding: 12px 16px; cursor: pointer; margin-top: 6px; display: flex; align-items: center; justify-content: center; gap: 8px;
    transition: background .15s, transform .08s; }
  .btn:hover:not(:disabled) { background: #075985; }
  .btn:active:not(:disabled) { transform: translateY(1px); }
  .btn:focus-visible { outline: 2px solid var(--accent-text); outline-offset: 2px; }
  .btn:disabled { background: var(--well); color: var(--muted); border: 1px solid var(--line); cursor: not-allowed; }
  .roles { margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--line); }
  .roles-t { font-size: 11px; font-weight: 600; color: var(--muted); letter-spacing: .5px; text-transform: uppercase; margin-bottom: 8px; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; }
  .pill { font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 999px; background: var(--well); color: var(--text); border: 1px solid var(--line); }
  .notice { margin: 16px 0 0; padding: 12px 14px; border-radius: 10px; background: var(--surface); border: 1px solid var(--line); font-size: 12px; color: var(--muted); }
  .notice b { color: var(--text); }
  .footer { margin-top: 14px; text-align: center; font-size: 11px; color: var(--faint); }

  @media (max-width: 760px) {
    .panel { grid-template-columns: 1fr; }
    .intro { border-right: 0; border-bottom: 1px solid var(--line); padding: 20px; gap: 16px; }
    .feats { display: none; }
    .form-side { padding: 24px 20px; }
  }
  @media (prefers-reduced-motion: reduce) { .map .link { animation: none; } }
</style>
</head>
<body>
  <main class="shell">
    <section class="panel" aria-labelledby="loginHeading">
      <div class="intro">
        <div class="brand">
          <div class="brand-mark" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/>
            </svg>
          </div>
          <div>
            <h1>Vaccine Cold-Chain Monitor</h1>
            <p>Group 3 · MTSFB IoT SSP Secured Gateway</p>
          </div>
        </div>

        <svg class="map" viewBox="0 0 320 112" role="img" aria-label="Fridge and power sensors send data over MQTTS with mutual TLS to the Pi gateway, which serves this dashboard">
          <path class="link" d="M66 44 H122"/><path class="link" d="M198 44 H254"/>
          <rect class="box" x="10" y="12" width="56" height="64" rx="10"/>
          <g class="ic" transform="translate(26,22)"><rect x="2" y="1" width="20" height="26" rx="3"/><path d="M2 11h20M6 5v3M6 15v5"/></g>
          <text class="lbl" x="38" y="96" text-anchor="middle">Sensors</text>
          <rect class="box" x="122" y="12" width="76" height="64" rx="10"/>
          <g class="ic" transform="translate(146,22)"><rect x="1" y="3" width="26" height="20" rx="3"/><path d="M7 8h6v6H7zM17 8h5M17 12h5M17 16h3M5 0v3M11 0v3M17 0v3M23 0v3"/></g>
          <text class="lbl" x="160" y="96" text-anchor="middle">Pi gateway</text>
          <rect class="box" x="254" y="12" width="56" height="64" rx="10"/>
          <g class="ic" transform="translate(270,24)"><rect x="0" y="1" width="24" height="16" rx="2"/><path d="M8 23h8M12 17v6M4 12l5-4 4 3 7-6"/></g>
          <text class="lbl" x="282" y="96" text-anchor="middle">Dashboard</text>
          <rect class="chip" x="72" y="50" width="44" height="16" rx="8"/><text class="chip-t" x="94" y="61" text-anchor="middle">mTLS</text>
          <rect class="chip" x="204" y="50" width="44" height="16" rx="8"/><text class="chip-t" x="226" y="61" text-anchor="middle">RBAC</text>
        </svg>

        <ul class="feats">
          <li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M14 14.8V4a2 2 0 0 0-4 0v10.8a4 4 0 1 0 4 0z"/></svg>
            <div>Live fridge and power status<span>Temperature, door and mains from both ESP32 nodes</span></div></li>
          <li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
            <div>R1–R4 threat detection<span>Device, gateway, anomaly and access rules</span></div></li>
          <li><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>
            <div>Tamper-evident audit log<span>Hash-chained record of sign-ins and commands</span></div></li>
        </ul>
      </div>

      <div class="form-side">
        <h2 id="loginHeading" class="card-title">Operator sign in</h2>
        <p class="card-sub">Role-based access to Clinic Fridge Monitoring &amp; Security Ops (SOC)</p>

        ${noticeBlock}
        ${errBlock}

        <form method="POST" action="/ui/login" autocomplete="on" id="loginForm">
          <input type="hidden" name="csrf" value="${escapeHtml(csrfToken)}">
          <input type="hidden" name="next" value="${escapeHtml(safeNext)}">

          <div class="field">
            <label for="username">Username</label>
            <div class="input-wrap">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>
              <input id="username" name="username" type="text" required autofocus
                     autocomplete="username" spellcheck="false" autocapitalize="none"
                     maxlength="48" placeholder="Enter your assigned operator ID">
            </div>
          </div>

          <div class="field">
            <label for="password">Password</label>
            <div class="input-wrap">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
              <input id="password" name="password" type="password" required
                     autocomplete="current-password" maxlength="128" placeholder="Enter your password">
              <button type="button" class="pw-toggle" id="pwToggle" aria-label="Show password">Show</button>
            </div>
            <div id="capsHint" class="caps-hint" role="status">Caps Lock is on</div>
          </div>

          <button type="submit" class="btn" id="submitBtn" ${lockoutSec > 0 ? "disabled" : ""}>
            ${lockoutSec > 0 ? `Locked (${lockoutSec}s)` : "Sign In"}
          </button>
        </form>

        <div class="roles" aria-label="Supported RBAC roles">
          <div class="roles-t">Access by role</div>
          <div class="pills">
            <span class="pill">RBAC · Admin</span>
            <span class="pill">SOC Operator</span>
            <span class="pill">Clinic Staff (Read-Only)</span>
          </div>
        </div>
      </div>
    </section>

    <div class="notice">
      <b>Security &amp; PDPA 2010 Audit Notice:</b> Authorized personnel only. Connecting IP address,
      sign-in attempts, and security actions are recorded in a tamper-evident audit log (retained ≤ 90 days)
      per MCMC MTSFB TC Gxxx:2026 &amp; TC G009:2024.
    </div>
    <div class="footer">IIB20804 IoT Application Security · UniKL MIIT</div>
  </main>
  <script>
    (function () {
      var pw = document.getElementById("password");
      var btn = document.getElementById("pwToggle");
      var caps = document.getElementById("capsHint");
      btn.addEventListener("click", function () {
        var show = pw.type === "password";
        pw.type = show ? "text" : "password";
        btn.textContent = show ? "Hide" : "Show";
        btn.setAttribute("aria-label", show ? "Hide password" : "Show password");
      });
      pw.addEventListener("keyup", function (e) {
        if (e.getModifierState) caps.style.display = e.getModifierState("CapsLock") ? "block" : "none";
      });
      var wait = ${Number(lockoutSec) || 0};
      var sub = document.getElementById("submitBtn");
      if (wait > 0 && sub) {
        var iv = setInterval(function () {
          wait -= 1;
          if (wait <= 0) {
            clearInterval(iv);
            sub.disabled = false;
            sub.textContent = "Sign In";
          } else {
            sub.textContent = "Locked (" + wait + "s)";
          }
        }, 1000);
      }
    })();
  </script>
</body>
</html>`;
}

function createAuthSystem(options) {
    const opts = options || {};
    const userDir = opts.userDir || process.cwd();
    const usersFile = opts.usersFile || path.join(userDir, "auth-users.json");
    const auditFile = opts.auditFile || path.join(userDir, "audit.jsonl");
    const trustProxy = Boolean(opts.trustProxy);
    const idleTimeoutMs = Number(opts.idleTimeoutMs) || 30 * 60 * 1000;
    const absTimeoutMs = Number(opts.absTimeoutMs) || 8 * 60 * 60 * 1000;
    const maxAttempts = Number(opts.maxAttempts) || 5;
    const failWindowMs = Number(opts.failWindowMs) || 5 * 60 * 1000;
    const lockoutMs = Number(opts.lockoutMs) || 60 * 1000;

    const bus = new EventEmitter();
    bus.setMaxListeners(20);
    const auditChain = new AuditChain(auditFile);

    const sessions = new Map();       // sid -> { sid, username, role, roleLabel, ip, createdAt, lastSeen, csrfToken }
    const socketUsers = new Map();    // socketid -> { sid, username, role, roleLabel, ip, socket }
    const failedByKey = new Map();    // key -> { times: [], lockedUntil: 0 }

    function loadUsers() {
        if (!fs.existsSync(usersFile)) return [];
        try {
            const parsed = JSON.parse(fs.readFileSync(usersFile, "utf8"));
            return Array.isArray(parsed.users) ? parsed.users : [];
        } catch (_) {
            return [];
        }
    }

    function findUser(username) {
        const want = String(username || "").trim().toLowerCase();
        if (!want) return null;
        return loadUsers().find((u) => String(u.username || "").toLowerCase() === want) || null;
    }

    function emitAudit(fields) {
        const entry = auditChain.append(fields);
        bus.emit("audit", entry);
        return entry;
    }

    function pruneSessions() {
        const now = Date.now();
        for (const [sid, s] of sessions.entries()) {
            if (now - s.lastSeen > idleTimeoutMs || now - s.createdAt > absTimeoutMs) {
                sessions.delete(sid);
            }
        }
    }

    function getSession(sid) {
        if (!sid) return null;
        const s = sessions.get(sid);
        if (!s) return null;
        const now = Date.now();
        if (now - s.lastSeen > idleTimeoutMs || now - s.createdAt > absTimeoutMs) {
            sessions.delete(sid);
            emitAudit({
                event: "session_expired",
                severity: "INFO",
                rule: "R4",
                layer: "application",
                actor: s.username,
                role: s.role,
                ip: s.ip,
                detail: `Session timed out for ${s.username} (${s.ip})`
            });
            return null;
        }
        s.lastSeen = now;
        return s;
    }

    function checkLockout(ip, username) {
        const now = Date.now();
        const keys = [`ip:${ip}`, `pair:${ip}:${String(username || "").toLowerCase()}`];
        let remainingMs = 0;
        for (const k of keys) {
            const st = failedByKey.get(k);
            if (st && st.lockedUntil > now) {
                remainingMs = Math.max(remainingMs, st.lockedUntil - now);
            }
        }
        return Math.ceil(remainingMs / 1000);
    }

    function recordFailure(ip, username) {
        const now = Date.now();
        const keys = [`ip:${ip}`, `pair:${ip}:${String(username || "").toLowerCase()}`];
        let lockedSec = 0;
        let maxCount = 0;
        for (const k of keys) {
            const st = failedByKey.get(k) || { times: [], lockedUntil: 0 };
            st.times = st.times.filter((t) => now - t <= failWindowMs);
            st.times.push(now);
            maxCount = Math.max(maxCount, st.times.length);
            if (st.times.length >= maxAttempts) {
                st.lockedUntil = now + lockoutMs;
                lockedSec = Math.ceil(lockoutMs / 1000);
            }
            failedByKey.set(k, st);
        }
        return { count: maxCount, lockedSec };
    }

    function clearFailures(ip, username) {
        failedByKey.delete(`pair:${ip}:${String(username || "").toLowerCase()}`);
    }

    function rolePerms(role) {
        return ROLES[role] || ROLES.clinic_viewer;
    }

    function uiMiddleware(req, res, next) {
        pruneSessions();
        const ip = getClientIp(req, trustProxy);
        const isSecure = Boolean(req.secure || (trustProxy && req.headers["x-forwarded-proto"] === "https"));
        const cookies = parseCookies(req.headers.cookie);
        const p = req.path || "/";

        setSecurityHeaders(res, p === "/login" || p === "/logout" || p.startsWith("/api/"));

        // 1. Login page (GET)
        if (p === "/login" && req.method === "GET") {
            const existing = getSession(cookies[SESSION_COOKIE]);
            if (existing) {
                res.statusCode = 302;
                res.setHeader("Location", "/ui/");
                return res.end();
            }
            const csrfToken = crypto.randomBytes(24).toString("hex");
            res.setHeader("Set-Cookie", cookieString(CSRF_COOKIE, csrfToken, {
                path: "/ui", httpOnly: true, sameSite: "Strict", secure: isSecure, maxAge: 1800
            }));
            const notice = req.query && req.query.loggedout === "1" ? "You have been signed out safely." : "";
            const nextUrl = (req.query && req.query.next) || "/ui/";
            const lockSec = checkLockout(ip, "");
            res.statusCode = 200;
            res.setHeader("Content-Type", "text/html; charset=utf-8");
            return res.end(renderLoginPage({
                csrfToken,
                errorMsg: lockSec > 0 ? `Too many failed sign-in attempts from ${ip}. Wait ${lockSec} s before retrying.` : "",
                lockoutSec: lockSec,
                nextUrl,
                noticeMsg: notice
            }));
        }

        // 2. Login submission (POST)
        if (p === "/login" && req.method === "POST") {
            readPostBody(req).then((body) => {
                const username = sanitizeText(body.username, 48);
                const password = typeof body.password === "string" ? body.password : "";
                const submittedCsrf = String(body.csrf || "");
                const cookieCsrf = String(cookies[CSRF_COOKIE] || "");
                const nextUrl = (typeof body.next === "string" && body.next.startsWith("/ui") && !body.next.startsWith("//"))
                    ? body.next : "/ui/";
                const freshCsrf = crypto.randomBytes(24).toString("hex");
                const wantsJson = String(req.headers.accept || "").includes("application/json");

                const sendFail = (statusCode, msg, lockSec) => {
                    res.statusCode = statusCode;
                    if (lockSec > 0) res.setHeader("Retry-After", String(lockSec));
                    res.setHeader("Set-Cookie", cookieString(CSRF_COOKIE, freshCsrf, {
                        path: "/ui", httpOnly: true, sameSite: "Strict", secure: isSecure, maxAge: 1800
                    }));
                    if (wantsJson) {
                        res.setHeader("Content-Type", "application/json; charset=utf-8");
                        return res.end(JSON.stringify({ error: msg, lockoutSec: lockSec || 0 }));
                    }
                    res.setHeader("Content-Type", "text/html; charset=utf-8");
                    return res.end(renderLoginPage({ csrfToken: freshCsrf, errorMsg: msg, lockoutSec: lockSec || 0, nextUrl }));
                };

                if (!cookieCsrf || !submittedCsrf || !safeEqual(cookieCsrf, submittedCsrf)) {
                    emitAudit({
                        event: "dashboard_login_csrf_fail",
                        severity: "WARN",
                        rule: "R4",
                        layer: "application",
                        actor: username || "anonymous",
                        role: "none",
                        ip,
                        detail: `Rejected login POST with invalid/missing CSRF token from ${ip}`
                    });
                    return sendFail(403, "Your sign-in form expired. Please try again.", 0);
                }

                const existingLock = checkLockout(ip, username);
                if (existingLock > 0) {
                    emitAudit({
                        event: "dashboard_login_lockout",
                        severity: "CRITICAL",
                        rule: "R4",
                        layer: "application",
                        actor: username || "anonymous",
                        role: "none",
                        ip,
                        detail: `Blocked login attempt during active lockout (${existingLock}s left) for '${username || "?"}' from ${ip}`
                    });
                    return sendFail(429, `Too many failed attempts. Account/IP locked for ${existingLock} seconds.`, existingLock);
                }

                const user = findUser(username);
                const valid = Boolean(user && user.disabled !== true && verifyPasswordScrypt(password, user.scryptHash));

                if (!valid) {
                    const fail = recordFailure(ip, username);
                    emitAudit({
                        event: fail.lockedSec > 0 ? "dashboard_login_lockout" : "dashboard_login_fail",
                        severity: fail.count >= 3 ? "CRITICAL" : "WARN",
                        rule: "R4",
                        layer: "application",
                        actor: username || "anonymous",
                        role: "none",
                        ip,
                        detail: fail.lockedSec > 0
                            ? `Login LOCKOUT (${fail.count} failures in ${failWindowMs / 60000}m) for '${username || "?"}' from ${ip}`
                            : `Failed dashboard login (#${fail.count}) for '${username || "?"}' from ${ip}`
                    });
                    if (fail.lockedSec > 0) {
                        return sendFail(429, `Too many failed attempts. Locked for ${fail.lockedSec} seconds.`, fail.lockedSec);
                    }
                    return sendFail(401, "Invalid username or password.", 0);
                }

                // Authenticated!
                clearFailures(ip, user.username);
                const sid = crypto.randomBytes(32).toString("hex");
                const role = ROLES[user.role] ? user.role : "clinic_viewer";
                const sessionCsrf = crypto.randomBytes(24).toString("hex");
                const now = Date.now();
                sessions.set(sid, {
                    sid,
                    username: user.username,
                    role,
                    roleLabel: ROLES[role].label,
                    ip,
                    createdAt: now,
                    lastSeen: now,
                    csrfToken: sessionCsrf
                });

                emitAudit({
                    event: "dashboard_login_success",
                    severity: "INFO",
                    rule: "R4",
                    layer: "application",
                    actor: user.username,
                    role,
                    ip,
                    detail: `Operator '${user.username}' (${ROLES[role].label}) signed in from ${ip}`
                });

                res.setHeader("Set-Cookie", [
                    cookieString(SESSION_COOKIE, sid, {
                        path: "/", httpOnly: true, sameSite: "Strict", secure: isSecure, maxAge: absTimeoutMs / 1000
                    }),
                    cookieString(CSRF_COOKIE, "", {
                        path: "/ui", httpOnly: true, sameSite: "Strict", secure: isSecure, maxAge: 0
                    })
                ]);
                if (wantsJson) {
                    res.statusCode = 200;
                    res.setHeader("Content-Type", "application/json; charset=utf-8");
                    return res.end(JSON.stringify({ ok: true, username: user.username, role, redirect: nextUrl }));
                }
                res.statusCode = 302;
                res.setHeader("Location", nextUrl);
                return res.end();
            });
            return;
        }

        // 3. Logout (POST)
        if (p === "/logout" && req.method === "POST") {
            const session = getSession(cookies[SESSION_COOKIE]);
            readPostBody(req).then((body) => {
                if (session) {
                    const submitted = String((body && body.csrf) || req.headers["x-csrf-token"] || "");
                    if (!safeEqual(session.csrfToken, submitted)) {
                        res.statusCode = 403;
                        res.setHeader("Content-Type", "application/json; charset=utf-8");
                        return res.end(JSON.stringify({ error: "Invalid CSRF token" }));
                    }
                    sessions.delete(session.sid);
                    // Disconnect active sockets owned by this session
                    for (const [sockId, info] of socketUsers.entries()) {
                        if (info.sid === session.sid) {
                            socketUsers.delete(sockId);
                            try { info.socket && info.socket.disconnect(true); } catch (_) {}
                        }
                    }
                    emitAudit({
                        event: "dashboard_logout",
                        severity: "INFO",
                        rule: "R4",
                        layer: "application",
                        actor: session.username,
                        role: session.role,
                        ip,
                        detail: `Operator '${session.username}' signed out from ${ip}`
                    });
                }
                res.setHeader("Set-Cookie", cookieString(SESSION_COOKIE, "", {
                    path: "/", httpOnly: true, sameSite: "Strict", secure: isSecure, maxAge: 0
                }));
                if (String(req.headers.accept || "").includes("application/json")) {
                    res.statusCode = 200;
                    res.setHeader("Content-Type", "application/json; charset=utf-8");
                    return res.end(JSON.stringify({ ok: true }));
                }
                res.statusCode = 302;
                res.setHeader("Location", "/ui/login?loggedout=1");
                return res.end();
            });
            return;
        }

        // 4. All other /ui/* routes require an active session
        const session = getSession(cookies[SESSION_COOKIE]);
        if (!session) {
            const accept = String(req.headers.accept || "");
            const isApi = p.startsWith("/api/");
            const isBrowserPage = !isApi && req.method === "GET" && accept.includes("text/html");

            if (p === "/" || isApi) {
                emitAudit({
                    event: "dashboard_unauth_access",
                    severity: "WARN",
                    rule: "R4",
                    layer: "application",
                    actor: "anonymous",
                    role: "none",
                    ip,
                    detail: `Unauthenticated ${req.method} /ui${p} blocked from ${ip}`
                });
            }

            if (isBrowserPage) {
                const target = encodeURIComponent(req.originalUrl || "/ui/");
                res.statusCode = 302;
                res.setHeader("Location", `/ui/login?next=${target}`);
                return res.end();
            }
            res.statusCode = 401;
            res.setHeader("WWW-Authenticate", 'Bearer realm="Vaccine Cold-Chain Monitor"');
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            return res.end(JSON.stringify({ error: "Unauthorized", login: "/ui/login" }));
        }

        // 5. Authenticated JSON API endpoints
        if (p === "/api/me" && req.method === "GET") {
            const perms = rolePerms(session.role);
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            return res.end(JSON.stringify({
                username: session.username,
                role: session.role,
                roleLabel: session.roleLabel,
                ip: session.ip,
                csrfToken: session.csrfToken,
                expiresAt: session.lastSeen + idleTimeoutMs,
                permissions: {
                    canCommand: perms.canCommand,
                    canAck: perms.canAck,
                    canVerifyAudit: perms.canVerifyAudit,
                    canExportSoc: perms.canExportSoc
                }
            }));
        }

        if (p === "/api/audit/verify" && req.method === "GET") {
            if (!rolePerms(session.role).canVerifyAudit) {
                emitAudit({
                    event: "rbac_denied",
                    severity: "WARN",
                    rule: "R4",
                    layer: "application",
                    actor: session.username,
                    role: session.role,
                    ip,
                    detail: `RBAC denied: '${session.username}' (${session.role}) requested /ui/api/audit/verify from ${ip}`
                });
                res.statusCode = 403;
                res.setHeader("Content-Type", "application/json; charset=utf-8");
                return res.end(JSON.stringify({ error: "Forbidden: SOC Operator or Admin role required" }));
            }
            const result = auditChain.verify();
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            return res.end(JSON.stringify(result));
        }

        if (p === "/api/audit/recent" && req.method === "GET") {
            if (!rolePerms(session.role).canVerifyAudit) {
                res.statusCode = 403;
                res.setHeader("Content-Type", "application/json; charset=utf-8");
                return res.end(JSON.stringify({ error: "Forbidden: SOC Operator or Admin role required" }));
            }
            res.statusCode = 200;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            return res.end(JSON.stringify({ entries: auditChain.recent(req.query && req.query.limit) }));
        }

        return next();
    }

    function ioMiddleware(socket, next) {
        // Preserve node-red-dashboard default Socket.IO protections
        if (socket.client && socket.client.conn && socket.client.conn.request &&
            socket.client.conn.request.url && socket.client.conn.request.url.indexOf("transport=websocket") !== -1) {
            socket.client.conn.close();
            return;
        }
        if (socket.handshake && socket.handshake.xdomain !== false) {
            socket.disconnect(true);
            return;
        }

        const req = socket.request || {};
        const headers = req.headers || {};
        const ip = getClientIp(req, trustProxy);
        const cookies = parseCookies(headers.cookie);
        const session = getSession(cookies[SESSION_COOKIE]);

        if (!session) {
            emitAudit({
                event: "socket_unauthorized",
                severity: "WARN",
                rule: "R4",
                layer: "application",
                actor: "anonymous",
                role: "none",
                ip,
                detail: `Rejected unauthenticated Socket.IO connection from ${ip}`
            });
            return next(new Error("Unauthorized"));
        }

        socketUsers.set(socket.id, {
            sid: session.sid,
            username: session.username,
            role: session.role,
            roleLabel: session.roleLabel,
            ip,
            socket
        });
        socket.on("disconnect", () => {
            socketUsers.delete(socket.id);
        });
        return next();
    }

    function buildAdminAuth() {
        let bcrypt = null;
        try { bcrypt = require("bcryptjs"); } catch (_) {}

        return {
            type: "credentials",
            sessionExpiryTime: Math.floor(absTimeoutMs / 1000),
            users: async function (username) {
                const u = findUser(username);
                if (!u || u.disabled === true) return null;
                const perms = rolePerms(u.role);
                if (!perms.editorPermissions) return null;
                return { username: u.username, permissions: perms.editorPermissions };
            },
            authenticate: async function (username, password) {
                const u = findUser(username);
                if (!u || u.disabled === true) return null;
                const perms = rolePerms(u.role);
                if (!perms.editorPermissions) return null;
                let ok = false;
                if (bcrypt && typeof u.bcryptHash === "string" && u.bcryptHash.startsWith("$2")) {
                    ok = await bcrypt.compare(String(password || ""), u.bcryptHash);
                } else {
                    ok = verifyPasswordScrypt(password, u.scryptHash);
                }
                if (!ok) return null;
                return { username: u.username, permissions: perms.editorPermissions };
            }
        };
    }

    function createAuditLogHandler() {
        return {
            level: "info",
            metrics: false,
            audit: true,
            handler: function () {
                return function (msg) {
                    if (!msg || msg.level !== 98) return; // Node-RED AUDIT log level = 98
                    const ev = String(msg.event || "");
                    const ip = normalizeIp(msg.ip || "local");
                    const actor = sanitizeText(
                        (msg.user && (msg.user.username || msg.user)) || msg.username || "system",
                        48
                    );

                    if (ev === "auth.login") {
                        emitAudit({
                            event: "editor_login_success",
                            severity: "INFO",
                            rule: "R4",
                            layer: "application",
                            actor,
                            role: "admin",
                            ip,
                            detail: `Node-RED editor login succeeded for '${actor}' from ${ip}`
                        });
                    } else if (ev === "auth.login.fail" || ev === "auth.login.fail.oauth") {
                        emitAudit({
                            event: "editor_login_fail",
                            severity: "CRITICAL",
                            rule: "R4",
                            layer: "application",
                            actor,
                            role: "none",
                            ip,
                            detail: `Node-RED editor login FAILED for '${actor}' from ${ip}`
                        });
                    } else if (ev === "flows.set" || ev === "nodes.install" || ev === "nodes.remove") {
                        emitAudit({
                            event: "config_change",
                            severity: "WARN",
                            rule: "R4",
                            layer: "application",
                            actor,
                            role: "admin",
                            ip,
                            detail: `Configuration change (${ev}) deployed by '${actor}' from ${ip}`
                        });
                    }
                };
            }
        };
    }

    // Public helper exposed to Node-RED function nodes via functionGlobalContext.secAuth
    const publicApi = {
        bus,
        ROLES,
        getSocketUser(socketId) {
            const info = socketUsers.get(socketId);
            if (!info) return null;
            const liveSession = getSession(info.sid);
            if (!liveSession) {
                socketUsers.delete(socketId);
                return null;
            }
            return {
                username: liveSession.username,
                role: liveSession.role,
                roleLabel: liveSession.roleLabel,
                ip: info.ip,
                permissions: rolePerms(liveSession.role)
            };
        },
        recordAction(fields) {
            return emitAudit(fields);
        },
        verifyAuditChain() {
            return auditChain.verify();
        },
        getRecentAudit(limit) {
            return auditChain.recent(limit);
        }
    };

    return {
        uiMiddleware,
        ioMiddleware,
        adminAuth: buildAdminAuth(),
        auditLogHandler: createAuditLogHandler(),
        publicApi,
        auditChain
    };
}

module.exports = {
    createAuthSystem,
    hashPasswordScrypt,
    verifyPasswordScrypt,
    AuditChain,
    ROLES
};
