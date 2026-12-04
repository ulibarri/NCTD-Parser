'use strict';

// Page layout of 2026-12-04: green Output / red Invalid Trips downloads, no
// Passengers download, and a search box above the Passengers grid.

const test = require('node:test');
const assert = require('node:assert/strict');
const { rules } = require('./helpers');
const { createApp } = require('../server');

test('downloads and Passengers search on the page', async () => {
  const server = createApp({ rules, catalogStore: null }).listen(0);
  await new Promise((r) => server.once('listening', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const es = await (await fetch(base + '/')).text();
    assert.doesNotMatch(es, /id="dlPasajeros"/);
    assert.match(es, /<a id="dlOutput" class="dl-ok"/);
    assert.match(es, /<a id="dlInvalid" class="dl-error"/);
    assert.match(es, /Descargar archivo CSV para TOBI/);
    assert.match(es, /<input type="search" id="pasajerosSearch"/);
    const en = await (await fetch(base + '/?lang=en')).text();
    assert.match(en, /Download TOBI CSV file/);
    assert.match(en, /Search by name, MRN or phone/);
  } finally { server.close(); }
});
