#!/usr/bin/env bash
# Stage 12 M11 revocation drill tests (no sudo).
#   bash 12_drill.sh before   attacker uses a copy of sensor02's key (forged power cut + flood); sensor01 works
#   bash 12_drill.sh after    stolen key rejected, new sensor02 key works, sensor01 unaffected, alert reached the SOC
exec 2>&1
cd /home/pi/pki || exit 1
S="-h gw.grp3.lab -p 8883 --cafile ca.crt"
D=/home/pi/drill; mkdir -p $D; chmod 700 $D
line(){ echo; echo "---------- $(date '+%H:%M:%S') $*"; }
t1(){ mosquitto_pub $S --cert "$1" --key "$2" -V mqttv5 -q 1 -t "$3" -m "$4"; echo "(exit $?)"; }
echo "== M11 revocation drill — phase: ${1:-?} — $(date '+%Y-%m-%d %H:%M:%S') =="

case "${1:-}" in
before)
  cp sensor02.crt $D/stolen_sensor02.crt; cp sensor02.key $D/stolen_sensor02.key; chmod 600 $D/*
  line "serial of the stolen sensor02 certificate"; openssl x509 -in $D/stolen_sensor02.crt -noout -serial -subject
  line "ATTACK: forged power cut + flood with the stolen sensor02 key (8 msgs in ~2 s)"
  for i in $(seq 1 8); do
    mosquitto_pub $S --cert $D/stolen_sensor02.crt --key $D/stolen_sensor02.key -t campus/sensor02/telemetry \
      -m "{\"device\":\"sensor02\",\"seq\":$((7000+i)),\"mains\":\"off\",\"off_s\":$((i*30)),\"note\":\"DRILL-attacker\"}" && printf "sent %d " $i
    sleep 0.25
  done; echo
  line "sensor01 still works"; t1 sensor01.crt sensor01.key campus/sensor01/telemetry \
    '{"device":"sensor01","seq":8001,"temp":5.0,"door":"closed","door_open_s":0,"alarm":"NONE","note":"DRILL"}'
  ;;
after)
  line "CRL loaded by the broker (same file as ~/pki/ca.crl)"; openssl crl -in ca.crl -noout -text | grep -A1 "Serial Number" | sed 's/^ */  /'
  line "why the stolen key fails: openssl verify -crl_check"
  openssl verify -CAfile ca.crt -CRLfile ca.crl -crl_check $D/stolen_sensor02.crt
  openssl verify -CAfile ca.crt -CRLfile ca.crl -crl_check sensor02.crt
  line "NEGATIVE stolen (revoked) sensor02 key"
  t1 $D/stolen_sensor02.crt $D/stolen_sensor02.key campus/sensor02/telemetry \
    '{"device":"sensor02","seq":7100,"mains":"off","off_s":999,"note":"DRILL-attacker-after"}'
  line "POSITIVE replacement sensor02 key (serial $(openssl x509 -in sensor02.crt -noout -serial | cut -d= -f2))"
  t1 sensor02.crt sensor02.key campus/sensor02/telemetry '{"device":"sensor02","seq":1,"mains":"on","off_s":0,"note":"DRILL-new-cert"}'
  line "POSITIVE sensor01 unaffected"
  t1 sensor01.crt sensor01.key campus/sensor01/telemetry '{"device":"sensor01","seq":8002,"temp":5.0,"door":"closed","door_open_s":0,"alarm":"NONE","note":"DRILL"}'
  sleep 3
  line "broker log"; journalctl -u mosquitto --since "-60 sec" -o cat --no-pager | grep -E "revoked|OpenSSL|u'sensor0" | tail -6
  line "Layer 2 alert sent to the SOC by logshipper"; journalctl -u logshipper --since "-60 sec" -o cat --no-pager | grep -o '"rule":"[a-z_]*","severity":"[A-Z]*","msg":"[^"]\{0,110\}' | tail -3
  ;;
*) echo "usage: bash $0 before|after"; exit 1;;
esac
