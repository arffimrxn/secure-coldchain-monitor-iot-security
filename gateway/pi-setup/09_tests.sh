#!/usr/bin/env bash
# Stage 9 evidence 61_/63_/64_: identity, closed plaintext port, rejected certs, ACL spoof. No sudo needed.
#   bash 09_tests.sh
exec 2>&1   # keep error messages in order with the headings
cd /home/pi/pki || exit 1
S="-h gw.grp3.lab -p 8883 --cafile ca.crt"
LAN=$(hostname -I | awk '{print $1}')
line(){ echo; echo "---------- $*"; }
echo "== Stage 9 mTLS / ACL tests on $(hostname) — $(date '+%Y-%m-%d %H:%M:%S') =="

line "MQTT ports listening (expect only 8883)"; ss -tln | grep -E ":(1883|8883)\b"

line "63a NEGATIVE plaintext: mosquitto_sub -h $LAN -p 1883"
mosquitto_sub -h "$LAN" -p 1883 -t '#' -W 5; echo "(exit $?)"

line "63b NEGATIVE TLS without a client certificate"
mosquitto_sub $S -t '#' -W 5; echo "(exit $?)"

line "63c NEGATIVE self-made certificate CN=sensor01 from a different CA"
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout /tmp/evil.key -out /tmp/evil.crt \
  -subj /CN=sensor01 -days 1 2>/dev/null
mosquitto_sub $S --cert /tmp/evil.crt --key /tmp/evil.key -t '#' -W 5; echo "(exit $?)"; rm -f /tmp/evil.*

# listener with the dashboard identity, to show what actually gets through
mosquitto_sub $S --cert dashboard.crt --key dashboard.key -t 'campus/+/telemetry' -v -W 12 > /tmp/dash_seen.txt 2>&1 &
sleep 2
line "64 NEGATIVE spoof: sensor02 certificate publishes to campus/sensor01/telemetry"
mosquitto_pub $S --cert sensor02.crt --key sensor02.key -V mqttv5 -q 1 -t campus/sensor01/telemetry \
  -m '{"device":"sensor01","seq":1,"temp":99,"note":"SPOOF"}'; echo "(exit $?)"

line "64b POSITIVE sensor01 certificate publishes to its own topic"
mosquitto_pub $S --cert sensor01.crt --key sensor01.key -V mqttv5 -q 1 -t campus/sensor01/telemetry \
  -m '{"device":"sensor01","seq":2,"temp":5.1,"door":"closed","door_open_s":0,"alarm":"NONE","note":"test64b"}'; echo "(exit $?)"

line "64c NEGATIVE dashboard identity tries to publish telemetry"
mosquitto_pub $S --cert dashboard.crt --key dashboard.key -V mqttv5 -q 1 -t campus/sensor01/telemetry \
  -m '{"device":"sensor01","seq":3,"temp":99,"note":"SPOOF-dashboard"}'; echo "(exit $?)"
wait
line "Received by the dashboard identity (only 64b may appear)"; cat /tmp/dash_seen.txt

line "61 identities authenticated on 8883 (broker log, username = certificate CN)"
grep -a "on port 8883\|u'" /var/log/mosquitto/mosquitto.log | grep -ao "as [^ ]* (p[0-9].*u'[a-z0-9]*')" | sed "s/(p.*u'/ user=/; s/')//" | sort -u -k3 | awk '{print $3, "  client-id:", $2}'
line "Rejected TLS handshakes in broker log"
grep -a "OpenSSL Error" /var/log/mosquitto/mosquitto.log | grep -v "unexpected eof" | tail -4
