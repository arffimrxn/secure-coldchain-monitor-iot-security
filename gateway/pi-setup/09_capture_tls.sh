#!/usr/bin/env bash
# Stage 9 evidence 62_ (M2): capture MQTT on 8883 while real telemetry is sent -> shows only TLS records.
#   sudo bash 09_capture_tls.sh
set -uo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with: sudo bash $0"; exit 1; }
OUT=/home/pi/evidence/62_tls_8883.pcapng; P=/home/pi/pki; mkdir -p /home/pi/evidence
tcpdump -i any -U -w "$OUT" port 8883 2>/dev/null & TD=$!
sleep 2
for i in 1 2 3 4 5; do
  sudo -u pi mosquitto_pub -h gw.grp3.lab -p 8883 --cafile $P/ca.crt --cert $P/sensor01.crt --key $P/sensor01.key \
    -t campus/sensor01/telemetry \
    -m "{\"device\":\"sensor01\",\"seq\":$((100+i)),\"temp\":4.$i,\"door\":\"closed\",\"door_open_s\":0,\"alarm\":\"NONE\",\"note\":\"capture62\"}"
  sleep 1
done
sleep 2; kill $TD; wait $TD 2>/dev/null
chown pi:pi "$OUT"; echo ">>> saved $OUT ($(stat -c %s "$OUT") bytes)"
