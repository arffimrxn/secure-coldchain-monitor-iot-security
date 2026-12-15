"use strict";
/**
 * Example Node-RED settings.js for Stage 10 (M6 RBAC) & Stage 12 (IAAA Audit).
 * Copy to ~/.node-red/settings.js on the Raspberry Pi 4 (or local userDir/settings.js),
 * set NODERED_CREDENTIAL_SECRET, and generate auth-users.json via gateway/manage_users.js.
 */
const path = require("path");
const { createAuthSystem } = require("./nodered_auth");

const userDir = __dirname;
const auth = createAuthSystem({
    userDir,
    usersFile: path.join(userDir, "auth-users.json"),
    auditFile: path.join(userDir, "audit.jsonl"),
    trustProxy: process.env.TRUST_PROXY === "1",
    idleTimeoutMs: 30 * 60 * 1000,
    maxAttempts: 5,
    failWindowMs: 5 * 60 * 1000,
    lockoutMs: 60 * 1000
});

module.exports = {
    flowFile: "flows.json",
    uiPort: process.env.PORT || 1880,
    credentialSecret: process.env.NODERED_CREDENTIAL_SECRET || "CHANGE_ME_SET_ENV_VAR_OUTSIDE_GIT",

    // Node-RED Flow Editor RBAC (admin = "*", soc_operator = "read", clinic_viewer = denied)
    adminAuth: auth.adminAuth,

    // Dashboard (/ui) Login Page, RBAC & Authenticated Socket.IO
    ui: {
        path: "ui",
        middleware: auth.uiMiddleware,
        ioMiddleware: auth.ioMiddleware
    },

    // Expose verified socket->user & hash-chained audit helper to Node-RED function nodes
    functionGlobalContext: {
        secAuth: auth.publicApi
    },

    // Persistent 90-day SOC event log & 24 h fridge log
    contextStorage: {
        default: { module: "memory" },
        file: { module: "localfilesystem" }
    },

    // Console logging + Node-RED audit bridge (captures editor logins + flows.set config changes)
    logging: {
        console: {
            level: "info",
            metrics: false,
            audit: true
        },
        auditBridge: auth.auditLogHandler
    }
};
