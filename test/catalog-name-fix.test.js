'use strict';

// v2.17.0 CATALOG-NAME-FIX-001 (AT-103): scripts/fix-catalog-names.js logic.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rules } = require('./helpers');
const { fixCatalogNames } = require('../src/catalog-migrations');

class ScanCommand { constructor(input) { this.input = input; } }
class UpdateCommand { constructor(input) { this.input = input; } }

/** Tiny in-memory stand-in for the DynamoDB DocumentClient (Scan + conditional Update). */
function fakeClient(items) {
  const table = new Map(items.map((i) => [i.mrn, { ...i }]));
  return {
    table,
    async send(cmd) {
      if (cmd instanceof ScanCommand) return { Items: [...table.values()].map((i) => ({ ...i })) };
      const { Key, ExpressionAttributeValues: v } = cmd.input;
      const item = table.get(Key.mrn);
      if (!item || item.firstName !== v[':of'] || item.lastName !== v[':ol']) {
        const err = new Error('The conditional request failed'); err.name = 'ConditionalCheckFailedException'; throw err;
      }
      item.firstName = v[':nf']; item.lastName = v[':nl'];
      return {};
    },
  };
}

const fix = rules.catalog_name_corrections;
const run = (client, apply, extra = {}) => fixCatalogNames({ client, commands: { ScanCommand, UpdateCommand }, table: 't', corrections: fix.passengers, prefix: 'NCTD', apply, ...extra });

test('rules: v2.17.0 catalog corrections', () => {
  assert.equal(fix.rule_id, 'CATALOG-NAME-FIX-001');
  assert.deepEqual(fix.passengers.map((p) => [p.mrn, p['Last Name'], p['First Name']]),
    [['NCTD3168', 'DURFEY', 'ANDREW (DREW)'], ['NCTD85175', 'MATTHEWS', 'SCOTT (MICHAEL)']]);
});

test('AT-103 dry run, apply, second run', async () => {
  const client = fakeClient([
    { mrn: 'NCTD3168', firstName: 'ANDREW', lastName: 'DURFEY', mrnNumber: '3168', telephone: '8584020500' },
    { mrn: 'NCTD1840', firstName: 'CONNIE', lastName: 'JOHNSON', mrnNumber: '1840', telephone: '8584020500' },
    { mrn: '#LEG_ID_V2_SEQ', last: 12 },
  ]);
  const dry = await run(client, false);
  assert.deepEqual(dry.toChange.map((r) => [r.mrn, r.from.firstName, r.to.firstName]), [['NCTD3168', 'ANDREW', 'ANDREW (DREW)']]);
  assert.deepEqual(dry.notFound.map((r) => r.mrn), ['NCTD85175']);
  assert.equal(client.table.get('NCTD3168').firstName, 'ANDREW'); // nothing written

  let backup = null;
  const applied = await run(client, true, { beforeWrite: (items) => { backup = items; } });
  assert.equal(applied.changed.length, 1);
  assert.equal(backup.length, 3);
  assert.deepEqual(client.table.get('NCTD3168'), { mrn: 'NCTD3168', firstName: 'ANDREW (DREW)', lastName: 'DURFEY', mrnNumber: '3168', telephone: '8584020500' });
  assert.equal(client.table.get('NCTD1840').firstName, 'CONNIE');

  const again = await run(client, true, { beforeWrite: () => { throw new Error('no backup expected'); } });
  assert.deepEqual([again.changed.length, again.unchanged.length, again.notFound.length], [0, 1, 1]);
});

test('AT-103 table not migrated to the prefix: key without NCTD', async () => {
  const client = fakeClient([
    { mrn: '3168', firstName: 'ANDREW', lastName: 'DURFEY' },
    { mrn: '85175', firstName: 'SCOTT', lastName: 'MATTHEWS' },
  ]);
  const r = await run(client, true);
  assert.deepEqual(r.changed.map((x) => x.mrn), ['3168', '85175']);
  assert.equal(client.table.get('85175').firstName, 'SCOTT (MICHAEL)');
});
