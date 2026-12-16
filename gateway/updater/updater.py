#!/usr/bin/env python3
"""Stage 9 Task 9.7 (M4) + IAAA Config Audit: apply a config update only if signed and newer.

    python3 updater.py config.json [--sig config.json.sig] [--pubkey fw_sign.pub]
                                   [--state state.json] [--audit-log updater_audit.jsonl]
    python3 updater.py --verify-audit updater_audit.jsonl

Order matters:
  1. verify the ECDSA P-256 / SHA-256 signature with fw_sign.pub  -> REJECTED: invalid signature
  2. only then parse the JSON and read "version"
  3. version <= current version                                  -> REJECTED: rollback attempt
  4. otherwise store the config + new version                    -> ACCEPTED: applying version N

Every update attempt (accepted or rejected) is written to a SHA-256 hash-chained audit log
(MTSFB TC Gxxx:2026 Table 9 #9, #15, #17) and can optionally be published to `secmon/gateway/config`.
Uses the openssl CLI (present on the Pi and in Git Bash), so no extra Python package is needed.
Exit code: 0 accepted/valid, 1 rejected/tampered, 2 usage/IO error.
"""
import argparse
import getpass
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import time

INITIAL_VERSION = 2  # version the device shipped with
GENESIS_HASH = "0" * 64


def canonical_audit_json(entry: dict) -> str:
    body = {k: entry[k] for k in (
        "seq", "ts", "iso", "event", "outcome", "reason", "actor",
        "old_version", "new_version", "config_file", "config_sha256", "prev_hash"
    )}
    return json.dumps(body, separators=(",", ":"), sort_keys=False)


def compute_hash(entry: dict) -> str:
    return hashlib.sha256(canonical_audit_json(entry).encode("utf-8")).hexdigest()


def append_audit(path: str, fields: dict) -> dict:
    seq = 0
    prev_hash = GENESIS_HASH
    if os.path.isfile(path):
        with open(path, encoding="utf-8") as f:
            lines = [ln.strip() for ln in f if ln.strip()]
        for ln in reversed(lines):
            try:
                last = json.loads(ln)
                seq = int(last["seq"])
                prev_hash = str(last["hash"])
                break
            except (ValueError, KeyError, TypeError):
                continue

    now = int(time.time())
    entry = {
        "seq": seq + 1,
        "ts": now,
        "iso": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)),
        "event": fields["event"],
        "outcome": fields["outcome"],
        "reason": fields["reason"],
        "actor": fields.get("actor") or getpass.getuser(),
        "old_version": fields["old_version"],
        "new_version": fields.get("new_version"),
        "config_file": os.path.basename(fields["config_file"]),
        "config_sha256": fields["config_sha256"],
        "prev_hash": prev_hash,
    }
    entry["hash"] = compute_hash(entry)
    parent = os.path.dirname(os.path.abspath(path))
    if parent:
        os.makedirs(parent, exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(entry, separators=(",", ":")) + "\n")
    return entry


def verify_audit_chain(path: str) -> tuple[bool, str]:
    if not os.path.isfile(path):
        return True, "Audit log empty (0 entries)"
    expected_prev = GENESIS_HASH
    count = 0
    with open(path, encoding="utf-8") as f:
        for idx, raw in enumerate(f, start=1):
            raw = raw.strip()
            if not raw:
                continue
            count += 1
            try:
                entry = json.loads(raw)
                if entry.get("prev_hash") != expected_prev:
                    return False, f"BROKEN prev_hash at line {idx} (seq={entry.get('seq')})"
                if entry.get("hash") != compute_hash(entry):
                    return False, f"HASH MISMATCH (tampered) at line {idx} (seq={entry.get('seq')})"
                expected_prev = entry["hash"]
            except (ValueError, KeyError, TypeError) as e:
                return False, f"Malformed audit entry at line {idx}: {e}"
    return True, f"VALID ({count} entries, head={expected_prev[:16]}...)"


def publish_secmon(args, entry: dict) -> None:
    if not args.mqtt_host:
        return
    try:
        import paho.mqtt.client as mqtt
    except ImportError:
        print("WARN: paho-mqtt not installed; skipped MQTT audit publish", file=sys.stderr)
        return
    severity = "LOW" if entry["outcome"] == "ACCEPTED" else "HIGH"
    payload = json.dumps({
        "layer": "gateway",
        "rule": entry["event"],
        "severity": severity,
        "msg": f"{entry['outcome']}: {entry['reason']} (v{entry['old_version']} -> v{entry['new_version']}, sha256={entry['config_sha256'][:12]})",
        "ts": entry["ts"],
    }, separators=(",", ":"))
    try:
        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="logshipper")
    except AttributeError:
        c = mqtt.Client(client_id="logshipper")
    if args.cafile:
        c.tls_set(ca_certs=args.cafile, certfile=args.cert, keyfile=args.key)
    c.connect(args.mqtt_host, args.mqtt_port, keepalive=15)
    c.loop_start()
    info = c.publish("secmon/gateway/config", payload, qos=1)
    info.wait_for_publish(timeout=5)
    c.loop_stop()
    c.disconnect()


def verify_signature(data: bytes, sig: bytes, pubkey: str) -> bool:
    # openssl reads files, so write the exact bytes we will use afterwards (no re-read race)
    with tempfile.TemporaryDirectory() as tmp:
        d, s = os.path.join(tmp, "data"), os.path.join(tmp, "sig")
        with open(d, "wb") as f:
            f.write(data)
        with open(s, "wb") as f:
            f.write(sig)
        r = subprocess.run(
            ["openssl", "dgst", "-sha256", "-verify", pubkey, "-signature", s, d],
            capture_output=True,
        )
        return r.returncode == 0 and b"Verified OK" in r.stdout


def load_state(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {"version": INITIAL_VERSION}


def save_state(path: str, state: dict) -> None:
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=2)
    os.replace(tmp, path)  # atomic: a crash never leaves a half-written state


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("config", nargs="?")
    ap.add_argument("--sig", help="signature file (default: <config>.sig)")
    ap.add_argument("--pubkey", default="fw_sign.pub")
    ap.add_argument("--state", default="updater_state.json", help="stores the current version and config")
    ap.add_argument("--audit-log", help="append SHA-256 hash-chained audit entries (default: alongside --state)")
    ap.add_argument("--verify-audit", metavar="AUDIT_LOG", help="verify integrity of a hash-chained audit log and exit")
    ap.add_argument("--mqtt-host", help="optional MQTT host to publish config update audit to secmon/gateway/config")
    ap.add_argument("--mqtt-port", type=int, default=8883)
    ap.add_argument("--cafile")
    ap.add_argument("--cert")
    ap.add_argument("--key")
    a = ap.parse_args()

    if a.verify_audit:
        ok, msg = verify_audit_chain(a.verify_audit)
        print(f"AUDIT CHAIN: {msg}")
        return 0 if ok else 1

    if not a.config:
        ap.error("config file is required unless --verify-audit is given")

    audit_path = a.audit_log or os.path.join(os.path.dirname(os.path.abspath(a.state)), "updater_audit.jsonl")

    try:
        with open(a.config, "rb") as f:
            data = f.read()
        with open(a.sig or a.config + ".sig", "rb") as f:
            sig = f.read()
    except OSError as e:
        print(f"ERROR: {e}")
        return 2
    if not os.path.isfile(a.pubkey):
        print(f"ERROR: public key not found: {a.pubkey}")
        return 2

    cfg_sha = hashlib.sha256(data).hexdigest()
    state = load_state(a.state)
    current = int(state.get("version", INITIAL_VERSION))
    print(f"current version: {current}")

    # 1. signature first — nothing in the file is trusted before this passes
    if not verify_signature(data, sig, a.pubkey):
        entry = append_audit(audit_path, {
            "event": "config_update_rejected",
            "outcome": "REJECTED",
            "reason": "invalid signature",
            "old_version": current,
            "new_version": None,
            "config_file": a.config,
            "config_sha256": cfg_sha,
        })
        publish_secmon(a, entry)
        print("REJECTED: invalid signature")
        return 1

    # 2. signed, now safe to parse
    try:
        cfg = json.loads(data)
        version = int(cfg["version"])
    except (ValueError, KeyError, TypeError):
        entry = append_audit(audit_path, {
            "event": "config_update_rejected",
            "outcome": "REJECTED",
            "reason": "malformed signed config",
            "old_version": current,
            "new_version": None,
            "config_file": a.config,
            "config_sha256": cfg_sha,
        })
        publish_secmon(a, entry)
        print("REJECTED: signed file is not a valid config (missing integer 'version')")
        return 1

    # 3. anti-rollback: a genuine but older (or same) signed config must not be re-applied
    if version <= current:
        entry = append_audit(audit_path, {
            "event": "config_rollback_blocked",
            "outcome": "REJECTED",
            "reason": f"rollback attempt (version {version} <= current {current})",
            "old_version": current,
            "new_version": version,
            "config_file": a.config,
            "config_sha256": cfg_sha,
        })
        publish_secmon(a, entry)
        print(f"REJECTED: rollback attempt (version {version} <= current {current})")
        return 1

    # 4. apply
    save_state(a.state, {"version": version, "config": cfg})
    entry = append_audit(audit_path, {
        "event": "config_update_applied",
        "outcome": "ACCEPTED",
        "reason": f"applied signed version {version}",
        "old_version": current,
        "new_version": version,
        "config_file": a.config,
        "config_sha256": cfg_sha,
    })
    publish_secmon(a, entry)
    print(f"ACCEPTED: applying version {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
