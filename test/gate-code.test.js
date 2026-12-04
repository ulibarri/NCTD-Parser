'use strict';

// v2.18.0 GATE-CODE-002: AT-104 to AT-106.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rules, row, run } = require('./helpers');
const { gateCode } = require('../src/parser/fields');
const { toCsv } = require('../src/parser/csv-export');

const GATE = rules.field_rules.pickup_gate_code;
const gate = async (comments) => (await run([row({ Comments: comments })])).destinationRows[0]['Pickup Gate Code'];

test('rules: v2.18.0 gate code patterns', () => {
  assert.equal(GATE.rule_id, 'GATE-CODE-002');
  assert.deepEqual(GATE.patterns.map((p) => p.name), ['gate_code', 'gate_number']);
  assert.equal(GATE.source, 'Comments'); // v1.4.0 settings kept by the deep merge
});

test('AT-104 GATE #0605 gives 0605', async () => {
  assert.equal(await gate('GATE #0605 -GO THROUGH WILLOW RIDGE DR GATE OFF LONGHORN'), '0605');
});

test('AT-105 GATE CODE 023 keeps the leading zero in the Output and the CSV', async () => {
  const r = await run([row({ Comments: 'GATE CODE 023' })]);
  assert.equal(r.destinationRows[0]['Pickup Gate Code'], '023');
  const csv = String(toCsv(r.destinationColumns, r.destinationRows));
  assert.match(csv, /,023,/);
});

test('AT-106 other gate texts', () => {
  const cases = [
    ['GATE BY TRANSIT CENTER', ''], ['GATE OFF LONGHORN', ''], ['THE SECURITY GATE', ''], ['Security Gatehouse, Northwest', ''],
    ['SPACE 91 GATE CODE 2456 GATE BY TRANSIT CENTER', '2456'], ['GATE: 12A', '12A'], ['gate code 8888#', '8888'],
    ['GATE CODE #8450', '8450'], ['GATE CODE:5900', '5900'], ['GATE NO. 77', '77'], ['GATE # 4410', '4410'],
  ];
  for (const [text, want] of cases) assert.equal(gateCode(text, GATE), want, text);
  assert.equal(gateCode('GATE #0605'), ''); // without the rule: v1.4.0 pattern only
});
