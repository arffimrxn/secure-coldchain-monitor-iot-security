import json
import os
import time
import requests
import paho.mqtt.client as mqtt

# Stage 11 (M8): HTTPS to Mobius; the server certificate is checked against the group CA
CSE = os.environ.get("MOBIUS_CSE", "https://mobius.grp3.lab:7579/Mobius")
# Stage 9: mutual TLS to Mosquitto as identity "bridge" (ACL: read campus/+/telemetry only)
MQTT_HOST = os.environ.get("MQTT_HOST", "gw.grp3.lab")
MQTT_PORT = int(os.environ.get("MQTT_PORT", "8883"))
PKI = os.environ.get("PKI_DIR", "/home/pi/pki")


def post_cin(device, payload):
    headers = {
        "X-M2M-Origin": "C" + device,
        "X-M2M-RI": f"rq-{device}-{int(time.time() * 1000)}",
        "X-M2M-RVI": "3",
        "Content-Type": "application/json;ty=4",
        "Accept": "application/json",
    }
    try:
        r = requests.post(
            f"{CSE}/{device}/telemetry",
            headers=headers,
            json={"m2m:cin": {"con": payload}},
            timeout=5,
            verify=f"{PKI}/ca.crt",
        )
        print(device, r.status_code, r.headers.get("X-M2M-RSC"), flush=True)
    except Exception as e:
        print(device, "ERROR:", e, flush=True)


def on_connect(client, userdata, flags, reason_code, properties):
    print("Connected to Mosquitto:", reason_code, flush=True)
    client.subscribe("campus/+/telemetry")


def on_message(client, userdata, msg):
    device = msg.topic.split("/")[1]
    try:
        payload = json.loads(msg.payload)
    except Exception:
        payload = msg.payload.decode("utf-8", errors="replace")
    post_cin(device, payload)


c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="bridge")
c.on_connect = on_connect
c.on_message = on_message
if MQTT_PORT != 1883:  # 1883 = Stage 6 plaintext baseline only
    c.tls_set(ca_certs=f"{PKI}/ca.crt", certfile=f"{PKI}/bridge.crt", keyfile=f"{PKI}/bridge.key")
c.connect(MQTT_HOST, MQTT_PORT)
c.loop_forever()
