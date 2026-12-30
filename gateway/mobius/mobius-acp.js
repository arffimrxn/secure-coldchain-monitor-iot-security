'use strict';
// Stage 11 (M7): create, link and test the oneM2M access control policies on Mobius 3.0.1.
//   node mobius-acp.js setup    create both ACPs, link them, create the retention-test containers
//   node mobius-acp.js test     positive and negative access tests
//   node mobius-acp.js seed     add three test rows for the retention test (M12)
//   node mobius-acp.js cleanup  remove the retention-test containers
// CSE_URL  default http://127.0.0.1:7579      after HTTPS: https://mobius.grp3.lab:7579
// CA_FILE  CA certificate, required for https
const http = require('http'), https = require('https'), fs = require('fs'), readline = require('readline');
const { Writable } = require('stream');

const BASE = new URL(process.env.CSE_URL || 'http://127.0.0.1:7579');
const TLS = BASE.protocol === 'https:';
const DEVICES = ['sensor01', 'sensor02'];
let n = 0;

function call(method, path, origin, ty, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : '';
    const headers = { 'X-M2M-Origin': origin, 'X-M2M-RI': `rq-s11-${Date.now()}-${++n}`, 'X-M2M-RVI': '3', Accept: 'application/json' };
    if (data) {
      headers['Content-Type'] = 'application/json' + (ty ? `;ty=${ty}` : '');
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    // Always connects to this PC, so the superuser origin never crosses the network.
    const opt = { host: '127.0.0.1', port: BASE.port, method, path: '/Mobius' + path, headers, timeout: 15000 };
    if (TLS) Object.assign(opt, { servername: BASE.hostname, ca: fs.readFileSync(process.env.CA_FILE) });
    const req = (TLS ? https : http).request(opt, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ http: res.statusCode, rsc: String(res.headers['x-m2m-rsc']), text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

function askHidden(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    const mute = new Writable({ write(chunk, enc, cb) { cb(); } });
    const rl = readline.createInterface({ input: process.stdin, output: mute, terminal: true });
    rl.question('', (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer.trim()); });
  });
}

function must(label, r, ok) {
  const good = ok.includes(r.rsc);
  console.log(`${good ? 'OK  ' : 'FAIL'} ${label.padEnd(48)} HTTP ${r.http}  RSC ${r.rsc}`);
  if (!good) { console.log('     ' + r.text.slice(0, 300)); process.exit(1); }
}

async function setup() {
  const su = await askHidden('Superuser origin (hidden): ');
  for (const d of DEVICES) {
    const name = `acp-${d}`;
    // acop: CREATE 1, RETRIEVE 2, UPDATE 4, DELETE 8, NOTIFY 16, DISCOVER 32
    const pv = { acr: [{ acor: ['C' + d], acop: 1 }, { acor: ['Cdashboard'], acop: 34 }] };
    // acop 0 gives nobody the right to change this ACP. Only the superuser, who skips all checks, can.
    const pvs = { acr: [{ acor: ['C' + d], acop: 0 }] };
    let r = await call('POST', '', su, 1, { 'm2m:acp': { rn: name, pv, pvs } });
    if (r.rsc === '4105') r = await call('PUT', `/${name}`, su, null, { 'm2m:acp': { pv, pvs } });
    must(`create ACP ${name}`, r, ['2001', '2004']);
    must(`link ${name} to ${d}`, await call('PUT', `/${d}`, su, null, { 'm2m:ae': { acpi: [`Mobius/${name}`] } }), ['2004']);
    must(`link ${name} to ${d}/telemetry`, await call('PUT', `/${d}/telemetry`, su, null, { 'm2m:cnt': { acpi: [`Mobius/${name}`] } }), ['2004']);
    must(`create ${d}/retention-test`, await call('POST', `/${d}`, 'C' + d, 3, { 'm2m:cnt': { rn: 'retention-test' } }), ['2001', '4105']);
  }
  console.log('\nLinked policies as stored:');
  for (const p of DEVICES.flatMap((d) => [`/${d}`, `/${d}/telemetry`])) {
    const obj = Object.values(JSON.parse((await call('GET', p, su)).text))[0];
    console.log(`  /Mobius${p}  acpi=${JSON.stringify(obj.acpi)}  creator=${obj.cr || obj.aei}`);
  }
}

async function test() {
  const cin = { 'm2m:cin': { con: 'stage11-access-test' } };
  const T = '/sensor01/telemetry', R = '/sensor01/retention-test';
  const cases = [
    ['P1 Csensor01 creates in its own container', 'POST', R, 'Csensor01', 4, cin, '2001'],
    ['P2 Cdashboard reads latest sensor01', 'GET', T + '/la', 'Cdashboard', null, null, '2000'],
    ['P3 Cdashboard reads latest sensor02', 'GET', '/sensor02/telemetry/la', 'Cdashboard', null, null, '2000'],
    ['P4 Cdashboard discovers readings', 'GET', T + '?fu=1&ty=4&lim=3', 'Cdashboard', null, null, '2000'],
    ['N1 Cfakehacker reads latest', 'GET', T + '/la', 'Cfakehacker', null, null, '4103'],
    ['N2 Cfakehacker creates a reading', 'POST', T, 'Cfakehacker', 4, cin, '4103'],
    ['N3 Cfakehacker discovers all containers', 'GET', '?fu=1&ty=3', 'Cfakehacker', null, null, '4103'],
    ['N4 Csensor02 reads sensor01', 'GET', T + '/la', 'Csensor02', null, null, '4103'],
    ['N5 Csensor02 creates in sensor01', 'POST', T, 'Csensor02', 4, cin, '4103'],
    ['N6 Cdashboard creates a reading', 'POST', T, 'Cdashboard', 4, cin, '4103'],
    ['N7 Cdashboard deletes a container', 'DELETE', R, 'Cdashboard', null, null, '4103'],
    ['N8 Csensor01 changes its own ACP', 'PUT', '/acp-sensor01', 'Csensor01', null, { 'm2m:acp': { lbl: ['x'] } }, '4103'],
  ];
  console.log(`Target ${BASE.origin}   ${new Date().toISOString()}`);
  let bad = 0;
  for (const [label, m, p, o, ty, body, want] of cases) {
    const r = await call(m, p, o, ty, body);
    if (r.rsc !== want) bad++;
    console.log(`${r.rsc === want ? 'PASS' : 'FAIL'} ${label.padEnd(44)} HTTP ${r.http}  RSC ${r.rsc}  (expected ${want})`);
  }
  console.log(`\n${cases.length - bad}/${cases.length} passed`);
  process.exitCode = bad ? 1 : 0;
}

async function seed() {
  for (const rn of ['age95', 'age88', 'fresh']) {
    must(`create test row ${rn}`, await call('POST', '/sensor01/retention-test', 'Csensor01', 4, { 'm2m:cin': { rn, con: 'retention test' } }), ['2001', '4105']);
  }
}

async function cleanup() {
  for (const d of DEVICES) must(`delete ${d}/retention-test`, await call('DELETE', `/${d}/retention-test`, 'C' + d), ['2002', '4004']);
}

const cmd = { setup, test, seed, cleanup }[process.argv[2]];
if (!cmd) { console.log('usage: node mobius-acp.js setup|test|seed|cleanup'); process.exit(2); }
cmd().catch((e) => { console.error('ERROR ' + (e.code || '') + ' ' + e.message); process.exit(1); });
