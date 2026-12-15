#!/usr/bin/env node
"use strict";
/**
 * Stage 10 (M6) & Stage 12 (IAAA) user & audit-chain manager for Node-RED.
 *
 * Usage:
 *   node gateway/manage_users.js add <users.json> <username> <role>     (asks for the password, hidden, twice)
 *   node gateway/manage_users.js list <users.json>
 *   node gateway/manage_users.js disable <users.json> <username>
 *   node gateway/manage_users.js verify-audit <audit.jsonl>
 *
 * Roles: admin | soc_operator | clinic_viewer
 * Keep auth-users.json OUT of Git (already listed in .gitignore).
 */

const fs = require("fs");
const path = require("path");
const { hashPasswordScrypt, AuditChain, ROLES } = require("./nodered_auth");

function loadBcrypt() {
    const candidates = [
        "bcryptjs",
        path.resolve(__dirname, "..", "..", "local-nodered", "node_modules", "bcryptjs"),
        path.resolve(process.env.HOME || process.env.USERPROFILE || "", ".node-red", "node_modules", "bcryptjs")
    ];
    for (const c of candidates) {
        try { return require(c); } catch (_) {}
    }
    return null;
}

function loadStore(file) {
    if (!fs.existsSync(file)) return { users: [] };
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

function saveStore(file, data) {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
}

const [, , cmd, targetFile, arg1, arg2, arg3] = process.argv;

// Read a password without echoing it, so it never lands in shell history or `ps` output.
function askHidden(prompt) {
    return new Promise((resolve) => {
        const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        rl.stdoutMuted = true;
        rl._writeToOutput = function (s) { if (!rl.stdoutMuted || s.includes(prompt)) rl.output.write(s); };
        rl.question(prompt, (answer) => { rl.output.write("\n"); rl.close(); resolve(answer); });
    });
}

if (cmd === "add" && arg3) {
    console.error("Do not put the password on the command line; run without it and type it at the prompt.");
    process.exit(2);
}

if (cmd === "add" && targetFile && arg1 && arg2) (async () => {
    const username = arg1.trim();
    const role = arg2.trim();
    const password = await askHidden(`Password for ${username}: `);
    if (password !== await askHidden("Repeat password: ")) {
        console.error("Passwords do not match.");
        process.exit(2);
    }
    if (!ROLES[role]) {
        console.error(`Invalid role '${role}'. Valid roles: ${Object.keys(ROLES).join(", ")}`);
        process.exit(2);
    }
    if (password.length < 10) {
        console.error("Password must be at least 10 characters (MTSFB TC Gxxx:2026 Table 9 #8).");
        process.exit(2);
    }
    const store = loadStore(targetFile);
    const bcrypt = loadBcrypt();
    const entry = {
        username,
        role,
        disabled: false,
        scryptHash: hashPasswordScrypt(password),
        bcryptHash: bcrypt ? bcrypt.hashSync(password, 10) : null,
        updatedAt: new Date().toISOString()
    };
    const idx = store.users.findIndex((u) => u.username.toLowerCase() === username.toLowerCase());
    if (idx >= 0) store.users[idx] = entry;
    else store.users.push(entry);
    saveStore(targetFile, store);
    console.log(`Saved user '${username}' (role=${role}, bcrypt=${Boolean(entry.bcryptHash)}) -> ${targetFile}`);
    process.exit(0);
})();

if (cmd === "list" && targetFile) {
    const store = loadStore(targetFile);
    if (!store.users.length) {
        console.log("No users configured.");
        process.exit(0);
    }
    store.users.forEach((u) => {
        console.log(`${u.username.padEnd(16)} role=${String(u.role).padEnd(14)} disabled=${Boolean(u.disabled)} updated=${u.updatedAt || "-"}`);
    });
    process.exit(0);
}

if (cmd === "disable" && targetFile && arg1) {
    const store = loadStore(targetFile);
    const u = store.users.find((x) => x.username.toLowerCase() === arg1.trim().toLowerCase());
    if (!u) {
        console.error(`User not found: ${arg1}`);
        process.exit(1);
    }
    u.disabled = true;
    u.updatedAt = new Date().toISOString();
    saveStore(targetFile, store);
    console.log(`Disabled user '${u.username}'`);
    process.exit(0);
}

if (cmd === "verify-audit" && targetFile) {
    const chain = new AuditChain(targetFile);
    const res = chain.verify();
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.valid ? 0 : 1);
}

if (!(cmd === "add" && targetFile && arg1 && arg2)) {
    console.log(`Usage:
  node gateway/manage_users.js add <users.json> <username> <admin|soc_operator|clinic_viewer>   (prompts for a password >= 10 chars)
  node gateway/manage_users.js list <users.json>
  node gateway/manage_users.js disable <users.json> <username>
  node gateway/manage_users.js verify-audit <audit.jsonl>`);
    process.exit(2);
}
