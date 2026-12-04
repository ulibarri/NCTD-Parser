'use strict';

// v2.15.0 FARE-DEFAULT-001: AT-95 to AT-98.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rules, row, run } = require('./helpers');
const { createApp } = require('../server');
const { parseDefaultFee } = require('../src/parser/pipeline');
const { stringify } = require('csv-stringify/sync');

const OPT = rules.field_rules.booking_fare.default_fee_option;

// Synthetic trips (no real passenger data)
const trips = [
  row({ 'Client Name': 'PEREZ,ANA', 'Client ID': '7001', PUTime: '07:35', Amount: '' }),
  row({ 'Client Name': 'LOPEZ,LUIS', 'Client ID': '7002', PUTime: '08:10', Amount: '0' }),
  row({ 'Client Name': 'RUIZ,EVA', 'Client ID': '7003', PUTime: '09:20', Amount: '5' }),
  row({ 'Client Name': 'RUIZ,EVA', 'Client ID': '7003', PUTime: '09:20', Amount: '', 'Passenger Ty': 'PCA' }),
  row({ 'Client Name': 'MORA,JOSE', 'Client ID': '7004', PUTime: '10:00', Amount: '5', 'Passenger Ty': 'COM' }),
  row({ 'Client Name': 'SOTO,LIA', 'Client ID': '7005', PUTime: '11:00', Amount: '$12.50' }),
  row({ 'Client Name': 'VEGA,RAUL', 'Client ID': '7006', PUTime: '12:00', Amount: '5.00' }),
  row({ 'Client Name': 'CRUZ,IRMA', 'Client ID': '7007', PUTime: '13:00', Amount: 'N/A' }),
  row({ 'Client Name': 'LARA,PAZ', 'Client ID': '7008', PUTime: '14:00', Amount: '0.00' }),
];
const fares = (r) => Object.fromEntries(r.destinationRows.map((d) => [d['Tobi MRN'], d['Booking Fare']]));

test('rules: v2.15.0 default fee option', () => {
  assert.equal(OPT.rule_id, 'FARE-DEFAULT-002');
  assert.deepEqual(OPT.excluded_passenger_classes, ['PCA']);
  assert.equal(OPT.label, 'Apply the following fee to all non PCA trips $');
  assert.equal(OPT.default_enabled, false);
  assert.equal(OPT.default_value, 6);
  assert.equal(OPT.editable, true);
  assert.deepEqual(OPT.replace_amounts, [5]);
  // v2.14.0 booking_fare settings kept by the deep merge
  assert.equal(rules.field_rules.booking_fare.source, 'Amount');
});

test('AT-95 checked with 6: client trips with Amount empty, 5, 5.00 and text get 6', async () => {
  const f = fares(await run(trips, { defaultFee: 6 }));
  assert.equal(f.NCTD7001, '6');
  assert.equal(f.NCTD7003, '6');
  assert.equal(f.NCTD7006, '6');
  assert.equal(f.NCTD7007, '6');
});

test('AT-96 checked with 6: 0 and other amounts kept; PCA never changed', async () => {
  const r = await run(trips, { defaultFee: 6 });
  const f = fares(r);
  assert.equal(f.NCTD7002, '0');
  assert.equal(f.NCTD7008, '0');
  assert.equal(f.NCTD7005, '12.5');
  assert.equal(f.NCTD7003PCA, '0');
  assert.equal(f.NCTD7004COM, '6'); // v2.16.0: COM follows CLI
  assert.deepEqual(r.summary.defaultFee, { value: 6, legs: 5 });
});

test('AT-97 unchecked: Output as in v2.14.0', async () => {
  const off = await run(trips);
  const f = fares(off);
  assert.equal(f.NCTD7001, '0');
  assert.equal(f.NCTD7003, '5');
  assert.equal(off.summary.defaultFee, null);
  const on = await run(trips, { defaultFee: 6 });
  // only Booking Fare of the four trips differs
  const diff = [];
  on.destinationRows.forEach((d, i) => { for (const c of off.destinationColumns) if (d[c] !== off.destinationRows[i][c]) diff.push([d['Tobi MRN'], c]); });
  assert.deepEqual(diff.map((x) => x[0]).sort(), ['NCTD7001', 'NCTD7003', 'NCTD7004COM', 'NCTD7006', 'NCTD7007']);
  assert.ok(diff.every((x) => x[1] === 'Booking Fare'));
});

test('AT-98 edited and invalid fees', async () => {
  assert.equal(parseDefaultFee('7.50', rules), 7.5);
  assert.equal(parseDefaultFee('$ 8', rules), 8);
  for (const bad of ['0', 'abc', '6.555', '-1', '', '1000', '6,5']) assert.equal(parseDefaultFee(bad, rules), null, bad);
  assert.equal(fares(await run(trips, { defaultFee: 7.5 })).NCTD7001, '7.5');

  const server = createApp({ rules, catalogStore: null }).listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const html = await (await fetch(base + '/')).text();
    assert.match(html, /id="feeToggle" \/>/); // unchecked by default
    assert.match(html, /id="feeValue" value="6"/);
    const csv = stringify([rules.source_columns, ...trips.map((r) => rules.source_columns.map((c) => r[c] ?? ''))]);
    const body = new FormData();
    body.append('file', new Blob([csv]), 'CFS_11.30.26.csv');
    const up = await (await fetch(`${base}/api/uploads/viajes`, { method: 'POST', body })).json();
    const job = (payload) => fetch(`${base}/api/jobs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ viajesUploadId: up.uploadId, ...payload }) });
    const bad = await job({ applyDefaultFee: true, defaultFee: 'abc' });
    assert.equal(bad.status, 400);
    const err = await bad.json();
    assert.equal(err.error, 'INVALID_DEFAULT_FEE');
    assert.deepEqual(err.details, { min: 0.01, max: 999.99, decimals: 2 });
    const ok = await (await job({ applyDefaultFee: true, defaultFee: '6' })).json();
    assert.deepEqual(ok.summary.defaultFee, { value: 6, legs: 5 });
    const out = await (await fetch(base + ok.downloads.output.url)).text();
    assert.match(out, /NCTD7001,.*,6,,/);
    const off = await (await job({ defaultFee: '9' })).json(); // unchecked: value ignored
    assert.equal(off.summary.defaultFee, null);
  } finally { server.close(); }
});

// v2.16.0 FARE-DEFAULT-002: only PCA is left out of the fee
test('AT-99 COM and COMP follow CLI', async () => {
  const r = await run([
    row({ 'Client Name': 'NUNEZ,ROSA', 'Client ID': '7101', PUTime: '07:00', Amount: '' }),
    row({ 'Client Name': 'NUNEZ,ROSA', 'Client ID': '7101', PUTime: '07:00', Amount: '', 'Passenger Ty': 'COM' }),
    row({ 'Client Name': 'DIAZ,OMAR', 'Client ID': '7102', PUTime: '08:00', Amount: '5', 'Passenger Ty': 'COMP' }),
    row({ 'Client Name': 'REYES,ALBA', 'Client ID': '7103', PUTime: '09:00', Amount: '0', 'Passenger Ty': 'COM' }),
  ], { defaultFee: 6 });
  const f = fares(r);
  assert.equal(f.NCTD7101, '6');
  assert.equal(f.NCTD7101COM, '6');
  assert.equal(f.NCTD7102COM, '6');
  assert.equal(f.NCTD7103COM, '0');
  assert.equal(r.summary.defaultFee.legs, 3);
});

test('AT-100 PCA keeps the fare from Amount', async () => {
  const r = await run([
    row({ 'Client Name': 'NUNEZ,ROSA', 'Client ID': '7201', PUTime: '07:00', Amount: '', 'Passenger Ty': 'PCA' }),
    row({ 'Client Name': 'DIAZ,OMAR', 'Client ID': '7202', PUTime: '08:00', Amount: '5', 'Passenger Ty': 'PCA' }),
    row({ 'Client Name': 'REYES,ALBA', 'Client ID': '7203', PUTime: '09:00', Amount: '0', 'Passenger Ty': 'PCA' }),
  ], { defaultFee: 6 });
  const f = fares(r);
  assert.deepEqual([f.NCTD7201PCA, f.NCTD7202PCA, f.NCTD7203PCA], ['0', '5', '0']);
  assert.equal(r.summary.defaultFee.legs, 0);
});
