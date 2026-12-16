#!/usr/bin/env python3
"""Stage 12 Layer 2 log source (M10 rule R2 / IAAA): gateway security events -> secmon/gateway/alerts.

Follows the systemd journal of Mosquitto, SSH, fail2ban, and UFW on the Raspberry Pi, turns
security-relevant lines (including connecting IP addresses, connection attempts, and configuration
reloads) into small JSON alerts and publishes them over mutual TLS as identity `logshipper`:

    {"layer":"gateway","rule":"ssh_failed_login","severity":"HIGH","ip":"192.168.0.50","msg":"...","ts":1733800000}

Runs on the Pi as the locked-down `logshipper.service` (user logshipper, groups adm + systemd-journal),
installed by gateway/pi-setup/10b_harden.sh. Mosquitto needs `log_dest syslog` to log into the journal.

Test without a broker (reads log lines from stdin, prints the alerts):
    python3 logshipper.py --dry-run < sample.log
"""
import argparse
import json
import re
import subprocess
import sys
import threading
import time

TOPIC = "secmon/gateway/alerts"

# Extract first IPv4 (or bracketed/rhost IPv6) address from Mosquitto, SSH, or fail2ban log lines
IP_RE = re.compile(
    r"(?:from\s+|rhost=|Ban\s+|Unban\s+)(?:\[)?((?:\d{1,3}\.){3}\d{1,3}|[0-9a-fA-F:]{3,39})(?:\])?"
    r"|\b((?:\d{1,3}\.){3}\d{1,3})\b"
)

# (rule, severity, regex) — first match wins. Severity: HIGH -> CRITICAL, MEDIUM -> WARN, LOW -> INFO on the SOC tab.
RULES = [
    ("acl_denied",              "HIGH",   re.compile(r"Denied (PUBLISH|SUBSCRIBE) .*from (\S+)", re.I)),
    ("mqtt_auth_fail",          "HIGH",   re.compile(r"Client (\S+) disconnected, not authori[sz]ed", re.I)),
    ("tls_handshake_fail",      "HIGH",   re.compile(r"OpenSSL Error|certificate verify failed|tlsv1 alert|"
                                                     r"peer did not return a certificate|ssl/tls alert", re.I)),
    ("ssh_failed_login",        "HIGH",   re.compile(r"Failed (password|publickey) for|Invalid user|"
                                                     r"Connection closed by authenticating user", re.I)),
    ("fail2ban_ban",            "HIGH",   re.compile(r"fail2ban.*\bBan\b|\bBan \d+\.\d+\.\d+\.\d+", re.I)),
    ("firewall_config_change",  "HIGH",   re.compile(r"\bufw\b.*(?:allow|deny|delete|disable|reset|reload)", re.I)),
    ("mosquitto_config_reload", "MEDIUM", re.compile(r"Reloading config\.|Config loaded from|Opening ipv[46] listen socket", re.I)),
    ("mqtt_client_lost",        "MEDIUM", re.compile(r"Client (\S+) (?:closed its connection|has exceeded timeout)", re.I)),
    ("mqtt_client_connect",     "LOW",    re.compile(r"New client connected from (\S+) as (\S+)", re.I)),
    ("ssh_login",               "LOW",    re.compile(r"Accepted (publickey|password) for", re.I)),
]

# Noise that matches the patterns above but is not an attack (e.g. a client that just lost power / was killed)
IGNORE = re.compile(r"unexpected eof while reading", re.I)

DEDUP_S = 5  # same rule+text within this window is sent once (stops log storms flooding the SOC feed)


def extract_ip(line: str) -> str:
    m = IP_RE.search(line)
    if not m:
        return ""
    candidate = m.group(1) or m.group(2) or ""
    # Strip trailing :port on IPv4:port tokens (e.g. 192.168.0.34:54321)
    if candidate.count(":") == 1 and "." in candidate:
        candidate = candidate.split(":", 1)[0]
    return candidate[:64]


def classify(line: str):
    line = line.strip()
    if not line or IGNORE.search(line):
        return None
    for rule, sev, rx in RULES:
        if rx.search(line):
            # keep only the message part, cap length; the dashboard also clips and strips newlines
            ev = {
                "layer": "gateway",
                "rule": rule,
                "severity": sev,
                "msg": line[-200:],
                "ts": int(time.time()),
            }
            ip = extract_ip(line)
            if ip:
                ev["ip"] = ip
            return ev
    return None


class Shipper:
    def __init__(self, publish):
        self.publish = publish
        self.seen = {}
        self.lock = threading.Lock()

    def handle(self, line: str):
        ev = classify(line)
        if not ev:
            return
        key = (ev["rule"], ev["msg"])
        now = time.monotonic()
        with self.lock:
            if now - self.seen.get(key, -DEDUP_S) < DEDUP_S:
                return
            self.seen[key] = now
            if len(self.seen) > 500:
                self.seen = {k: t for k, t in self.seen.items() if now - t < DEDUP_S}
        self.publish(json.dumps(ev, separators=(",", ":")))


def follow(cmd, shipper):
    """Run a follower command (tail -F / journalctl -f) forever, restarting it if it exits."""
    while True:
        try:
            p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, errors="replace")
            for line in p.stdout:
                shipper.handle(line)
        except OSError as e:
            print(f"source {cmd[0]} failed: {e}", file=sys.stderr, flush=True)
        time.sleep(5)


def mqtt_publisher(a):
    import paho.mqtt.client as mqtt
    try:
        c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="logshipper")
    except AttributeError:  # paho-mqtt 1.x
        c = mqtt.Client(client_id="logshipper")
    c.tls_set(ca_certs=a.cafile, certfile=a.cert, keyfile=a.key)  # verifies the broker cert + hostname
    c.reconnect_delay_set(1, 30)
    c.connect_async(a.host, a.port, keepalive=30)
    c.loop_start()

    def publish(payload):
        c.publish(TOPIC, payload, qos=1)
        print(payload, flush=True)
    return publish


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--host", default="gw.grp3.lab")
    ap.add_argument("--port", type=int, default=8883)
    ap.add_argument("--cafile", default="/home/pi/pki/ca.crt")
    ap.add_argument("--cert", default="/home/pi/pki/logshipper.crt")
    ap.add_argument("--key", default="/home/pi/pki/logshipper.key")
    ap.add_argument("--dry-run", action="store_true", help="read lines from stdin and print alerts, no MQTT")
    a = ap.parse_args()

    if a.dry_run:
        sh = Shipper(lambda p: print(p, flush=True))
        for line in sys.stdin:
            sh.handle(line)
        return

    sh = Shipper(mqtt_publisher(a))
    # one journal stream for all four: no log-file permissions, and log rotation cannot break it
    sources = [
        ["journalctl", "-f", "-n0", "-o", "cat",
         "-u", "mosquitto.service", "-u", "ssh.service", "-u", "fail2ban.service", "-u", "ufw.service"],
    ]
    for cmd in sources:
        threading.Thread(target=follow, args=(cmd, sh), daemon=True).start()
    print(f"logshipper: following {len(sources)} sources -> {TOPIC} on {a.host}:{a.port}", flush=True)
    while True:
        time.sleep(3600)


if __name__ == "__main__":
    main()
