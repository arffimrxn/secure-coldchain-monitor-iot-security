#!/usr/bin/env python3
"""Stage 9 Task 9.7 (M4): apply a config update only if it is signed and newer.

    python3 updater.py config.json [--sig config.json.sig] [--pubkey fw_sign.pub] [--state state.json]

Order matters:
  1. verify the ECDSA P-256 / SHA-256 signature with fw_sign.pub  -> REJECTED: invalid signature
  2. only then parse the JSON and read "version"
  3. version <= current version                                  -> REJECTED: rollback attempt
  4. otherwise store the config + new version                    -> ACCEPTED: applying version N

Uses the openssl CLI (present on the Pi and in Git Bash), so no extra Python package is needed.
Exit code: 0 accepted, 1 rejected, 2 usage/IO error.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

INITIAL_VERSION = 2  # version the device shipped with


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
    ap.add_argument("config")
    ap.add_argument("--sig", help="signature file (default: <config>.sig)")
    ap.add_argument("--pubkey", default="fw_sign.pub")
    ap.add_argument("--state", default="updater_state.json", help="stores the current version and config")
    a = ap.parse_args()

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

    state = load_state(a.state)
    current = int(state.get("version", INITIAL_VERSION))
    print(f"current version: {current}")

    # 1. signature first — nothing in the file is trusted before this passes
    if not verify_signature(data, sig, a.pubkey):
        print("REJECTED: invalid signature")
        return 1

    # 2. signed, now safe to parse
    try:
        cfg = json.loads(data)
        version = int(cfg["version"])
    except (ValueError, KeyError, TypeError):
        print("REJECTED: signed file is not a valid config (missing integer 'version')")
        return 1

    # 3. anti-rollback: a genuine but older (or same) signed config must not be re-applied
    if version <= current:
        print(f"REJECTED: rollback attempt (version {version} <= current {current})")
        return 1

    # 4. apply
    save_state(a.state, {"version": version, "config": cfg})
    print(f"ACCEPTED: applying version {version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
