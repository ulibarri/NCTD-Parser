#!/usr/bin/env node
'use strict';

// One-time correction of passenger names in a DynamoDB catalog table
// (rules v2.17.0, CATALOG-NAME-FIX-001). The passengers and their names
// come from catalog_name_corrections in the active rules.
//
//   Dry run (writes nothing):
//     node --env-file=.env scripts/fix-catalog-names.js --table nctd-passengers-stage
//   Apply (backup in backups/, then update the names):
//     node --env-file=.env scripts/fix-catalog-names.js --table nctd-passengers-stage --apply
//
// Reads AWS_REGION, CATALOG_TABLE, AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY.
// --table must be the same table as CATALOG_TABLE, so the wrong .env cannot
// touch production by mistake. The IAM user needs Scan and UpdateItem.

const fs = require('node:fs');
const path = require('node:path');
const { loadRules } = require('../src/rules');
const { fixCatalogNames } = require('../src/catalog-migrations');

function arg(name) {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1] || '';
}

const show = (n) => `${n.lastName} / ${n.firstName}`;

async function main() {
  const apply = process.argv.includes('--apply');
  const table = arg('--table');
  const envTable = String(process.env.CATALOG_TABLE || '').trim();
  const region = String(process.env.AWS_REGION || '').trim();
  if (!table) throw new Error('Pass --table with the table name (the same one as CATALOG_TABLE).');
  if (table !== envTable) throw new Error(`--table ${table} is not CATALOG_TABLE (${envTable || 'empty'}). Check the .env file you used.`);
  if (!region) throw new Error('AWS_REGION is empty.');
  const rules = loadRules();
  const fix = rules.catalog_name_corrections;
  if (!fix || !(fix.passengers || []).length) throw new Error('The active rules have no catalog_name_corrections.');
  const prefix = (rules.field_rules.tobi_mrn && rules.field_rules.tobi_mrn.prefix) || '';

  const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
  const lib = require('@aws-sdk/lib-dynamodb');
  const client = lib.DynamoDBDocumentClient.from(new DynamoDBClient({ region, maxAttempts: 8 }));

  console.log(`Rules ${rules.specification.version} · ${fix.rule_id} · table ${table} (${region}) · ${apply ? 'APPLY' : 'dry run'}`);
  let backupFile = null;
  const report = await fixCatalogNames({
    client,
    commands: lib,
    table,
    corrections: fix.passengers,
    prefix,
    apply,
    beforeWrite: (items) => {
      const dir = path.join(__dirname, '..', 'backups');
      fs.mkdirSync(dir, { recursive: true });
      backupFile = path.join(dir, `${table}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
      fs.writeFileSync(backupFile, JSON.stringify(items, null, 2));
    },
  });

  console.log(`Items read: ${report.scanned}`);
  if (backupFile) console.log(`Backup: ${backupFile}`);
  const list = (title, rows, fmt) => {
    if (!rows.length) return;
    console.log(`\n${title} (${rows.length}):`);
    rows.forEach((r) => console.log(`  ${fmt(r)}`));
  };
  if (apply) list('Changed', report.changed, (r) => `${r.mrn}: ${show(r.from)} -> ${show(r.to)}`);
  else list('Would change', report.toChange, (r) => `${r.mrn}: ${show(r.from)} -> ${show(r.to)}`);
  list('Already correct', report.unchanged, (r) => `${r.mrn}: ${show(r.to)}`);
  list('Not in the table (will be saved with the new name the first time it is processed)', report.notFound, (r) => `${r.mrn}: ${show(r.want)}`);
  list('FAILED', report.failed, (r) => `${r.mrn}: ${r.error}`);
  if (!apply) console.log(report.toChange.length ? '\nNothing was written. Run again with --apply to correct.' : '\nNothing to correct.');
  else if (!report.failed.length) console.log('\nDone. Running it again changes nothing.');
  process.exitCode = report.failed.length ? 1 : 0;
}

main().catch((err) => {
  console.error(`Error: ${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}`);
  process.exitCode = 1;
});
