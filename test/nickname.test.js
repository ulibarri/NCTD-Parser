'use strict';

// v2.8.1 CLIENT-NAME-NICKNAME-001, turned off in v2.17.0 (CLIENT-NAME-AS-RECEIVED-001):
// AT-59 to AT-62 now expect the name as received. SOURCE-SPECIAL-CHARS-001 still
// leaves Client Name out.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rules, row, run } = require('./helpers');

const one = async (name, extra = {}) => (await run([row({ 'Client Name': name, ...extra })])).destinationRows[0];

test('rules: nickname rule off since v2.17.0, character cleanup not on Client Name, CBLA kept', () => {
  assert.ok(rules.specification.changelog.some((c) => c.version === '2.8.1'));
  assert.ok(!rules.normalization.source_character_cleanup.columns.includes('Client Name'));
  assert.equal(rules.field_rules.client_name.nickname_removal.rule_id, 'CLIENT-NAME-NICKNAME-001');
  assert.equal(rules.field_rules.client_name.nickname_removal.enabled, false);
  assert.equal(rules.field_rules.client_name.as_received.rule_id, 'CLIENT-NAME-AS-RECEIVED-001');
  assert.ok(!rules.processing_pipeline.includes('remove_client_name_nicknames'));
  assert.deepEqual(rules.field_rules.tobi_tags.rules[0].phrases.sort(),
    ['CAN NOT BE LEFT ALONE', 'CANNOT BE LEFT ALONE', 'CBLA', 'DO NOT LEAVE ALONE', 'DO NOT LEAVE UNATTENDED']);
});

test('AT-59 nickname between [ ], double quotes or curly quotes stays in the name', async () => {
  for (const [name, last, first] of [['DOE,JANE [JJ]', 'DOE', 'JANE [JJ]'], ['DOE,JANE "JJ"', 'DOE', 'JANE "JJ"'], ['DOE,JANE “JJ”', 'DOE', 'JANE “JJ”'], ['DOE (JD),JANE', 'DOE (JD)', 'JANE']]) {
    const d = await one(name);
    assert.deepEqual([d['Last Name'], d['First Name'], d['Booking Notes']], [last, first, ''], name);
  }
});

test('AT-60 Booking Notes without a Nickname note', async () => {
  const d = await one('MATTHEWS,SCOTT  (MICHAEL)', { Comments: 'CALL ON ARRIVAL', 'Space Type': 'LR' });
  assert.equal(d['Booking Notes'], 'CALL ON ARRIVAL, Lift Required');
  const cbla = await one('MATTHEWS,SCOTT (MICHAEL)', { Comments: 'CBLA' });
  assert.equal(cbla['Tobi Tags'], 'CBLA'); // the CBLA phrase still tags (decision 2026-11-15)
  assert.equal(cbla['Booking Notes'], 'CBLA');
});

test('AT-61 DOE,(JANE) is valid with First Name (JANE)', async () => {
  const r = await run([row({ 'Client Name': 'DOE,(JANE)' })]);
  assert.equal(r.invalidRows.length, 0);
  assert.deepEqual([r.destinationRows[0]['Last Name'], r.destinationRows[0]['First Name']], ['DOE', '(JANE)']);
});

test('AT-62 apostrophes and unmatched delimiters kept as received', async () => {
  const a = await one("O'BRIEN,PAT");
  assert.deepEqual([a['Last Name'], a['First Name'], a['Booking Notes']], ["O'BRIEN", 'PAT', '']);
  const b = await one('SMITH,ANN (ANNIE');
  assert.deepEqual([b['Last Name'], b['First Name'], b['Booking Notes']], ['SMITH', 'ANN (ANNIE', '']);
});

test('AT-101 DURFEY,ANDREW (DREW): name as received, also in the catalog', async () => {
  for (const name of ['DURFEY,ANDREW (DREW)', 'DURFEY, ANDREW (DREW)']) {
    const r = await run([row({ 'Client Name': name, 'Client ID': '3168' })]);
    const d = r.destinationRows[0];
    assert.deepEqual([d['Tobi MRN'], d['Last Name'], d['First Name'], d['Booking Notes']], ['NCTD3168', 'DURFEY', 'ANDREW (DREW)', '']);
    assert.deepEqual(r.catalog.rows.map((c) => [c['Last Name'], c['First Name']]), [['DURFEY', 'ANDREW (DREW)']]);
  }
});

test('AT-102 companion with a nickname keeps it before -PCA', async () => {
  const d = await one('DOE,JANE "JJ"', { 'Passenger Ty': 'PCA' });
  assert.deepEqual([d['Last Name'], d['First Name']], ['DOE', 'JANE "JJ"-PCA']);
});

test('addresses still drop ( ) [ ] and keep the text (SOURCE-SPECIAL-CHARS-001)', async () => {
  const d = await one('DOE,JANE', { DOAddress: '200 MISSION AVE (STE 5)', PUCity: '(OCEANSIDE)' });
  assert.deepEqual([d['Dropoff Address'], d['Dropoff Suite'], d['Pickup City'], d['Booking Notes']], ['200 MISSION AVE', 'STE 5', 'OCEANSIDE', '']);
});
