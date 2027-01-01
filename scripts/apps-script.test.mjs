/**
 * Runs the real apps-script/Code.gs against a pretend spreadsheet.
 *
 *   npm test
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadScript, get, post } from './gas-fakes.mjs';

// 10:30pm in Los Angeles on 21 Oct 2026 — already the 22nd in UTC, which is
// exactly the mistake the script must not make.
const LATE_CLOSE = Date.UTC(2026, 9, 22, 5, 30);

let n = 0;
const opId = () => `test-op-${String(++n).padStart(4, '0')}`;

function fresh() {
  const loaded = loadScript();
  loaded.clock.now = LATE_CLOSE;
  loaded.script.setup();
  return loaded;
}

test('setup builds both tabs with every item as a column, in order', () => {
  const { spreadsheet } = fresh();
  assert.deepEqual(
    spreadsheet.getSheets().map((s) => s.getName()),
    ['Daily Counts', 'Tap Log'],
  );
  const header = spreadsheet.getSheetByName('Daily Counts').cells[0];
  assert.equal(header[0], 'Date');
  assert.equal(header[1], 'CFA Sauce');
  assert.equal(header.at(-1), 'Total');
  assert.equal(header.length, 34 + 2);
});

test('running setup again changes nothing', () => {
  const { script, spreadsheet } = fresh();
  post(script, { opId: opId(), deltas: { ranch: 2 } });
  const before = JSON.stringify(spreadsheet.sheets.map((s) => s.cells));
  script.setup();
  assert.equal(JSON.stringify(spreadsheet.sheets.map((s) => s.cells)), before);
});

test('the day is the Los Angeles day, not the UTC one', () => {
  const { script } = fresh();
  assert.equal(get(script).date, '2026-10-21');
});

test('taps from every device add up into one row, with a Total, and are logged', () => {
  const { script, spreadsheet } = fresh();
  post(script, { opId: opId(), deltas: { 'cfa-sauce': 3, ketchup: 1 } });
  const reply = post(script, { opId: opId(), deltas: { 'cfa-sauce': 2 } });

  assert.equal(reply.ok, true);
  assert.equal(reply.counts['cfa-sauce'], 5);
  assert.equal(reply.counts.ketchup, 1);
  assert.equal(reply.counts.ranch, 0);

  const counts = spreadsheet.getSheetByName('Daily Counts').cells;
  assert.equal(counts.length, 2);
  assert.equal(counts[1][0], '2026-10-21');
  assert.equal(counts[1][1], 5);
  assert.equal(counts[1].at(-1), 6);

  const log = spreadsheet.getSheetByName('Tap Log').cells.slice(1);
  assert.deepEqual(
    log.map((r) => r.slice(1)),
    [
      ['2026-10-21', 'Sauces', 'CFA Sauce', 3],
      ['2026-10-21', 'Condiments', 'Ketchup', 1],
      ['2026-10-21', 'Sauces', 'CFA Sauce', 2],
    ],
  );
});

test('the same batch sent twice is only counted once', () => {
  const { script } = fresh();
  const id = opId();
  post(script, { opId: id, deltas: { mayo: 4 } });
  const again = post(script, { opId: id, deltas: { mayo: 4 } });
  assert.equal(again.duplicate, true);
  assert.equal(again.counts.mayo, 4);
});

test('a correction never takes a count below zero, and logs what really changed', () => {
  const { script, spreadsheet } = fresh();
  post(script, { opId: opId(), deltas: { honey: 1 } });
  const reply = post(script, { opId: opId(), deltas: { honey: -3, salt: -1 } });
  assert.equal(reply.counts.honey, 0);
  assert.equal(reply.counts.salt, 0);
  const log = spreadsheet.getSheetByName('Tap Log').cells.slice(1);
  assert.deepEqual(log.at(-1).slice(3), ['Honey', -1]);
  assert.equal(log.length, 2);
});

test('unknown items are ignored and silly numbers refused', () => {
  const { script } = fresh();
  const reply = post(script, { opId: opId(), deltas: { gravy: 5, ranch: 1 } });
  assert.equal(reply.counts.gravy, undefined);
  assert.equal(reply.counts.ranch, 1);
  const refused = post(script, { opId: opId(), deltas: { ranch: 100000 } });
  assert.equal(refused.ok, false);
  assert.equal(post(script, { deltas: { ranch: 1 } }).ok, false);
});

test('a new day starts from zero in a new row; late taps land on their own day', () => {
  const { script, spreadsheet, clock } = fresh();
  post(script, { opId: opId(), deltas: { sugar: 2 } });

  clock.now = LATE_CLOSE + 12 * 3600 * 1000; // next morning
  assert.equal(get(script).counts.sugar, 0);
  post(script, { opId: opId(), deltas: { sugar: 1 } });
  // An iPad that was offline at close sends last night's tap this morning.
  post(script, { opId: opId(), date: '2026-10-21', deltas: { sugar: 1 } });

  assert.equal(get(script, { date: '2026-10-21' }).counts.sugar, 3);
  assert.equal(get(script).counts.sugar, 1);
  const rows = spreadsheet.getSheetByName('Daily Counts').cells.slice(1).map((r) => r[0]);
  assert.deepEqual(rows, ['2026-10-21', '2026-10-22']);
});

test('a date from the future is treated as today', () => {
  const { script } = fresh();
  const reply = post(script, { opId: opId(), date: '2027-01-01', deltas: { forks: 1 } });
  assert.equal(reply.date, '2026-10-21');
});

test('an item added to the list later gets its own new column', () => {
  const { script, spreadsheet } = fresh();
  const header = spreadsheet.getSheetByName('Daily Counts').cells[0];
  header.splice(header.indexOf('Spoons'), 1, ''); // pretend Spoons is new
  post(script, { opId: opId(), deltas: { spoons: 2 } });
  const after = spreadsheet.getSheetByName('Daily Counts').cells;
  assert.equal(after[0].at(-1), 'Spoons');
  assert.equal(after[1].at(-1), 2);
});

test('seasonal items start off, and a switch is remembered for every device', () => {
  const { script, clock } = fresh();
  assert.deepEqual(get(script).seasonal, []);

  const on = post(script, { seasonal: { syrup: true } });
  assert.equal(on.ok, true);
  assert.deepEqual(on.seasonal, ['syrup']);

  clock.now += 40 * 24 * 3600 * 1000; // long after any cache has run out
  assert.deepEqual(get(script).seasonal, ['syrup']);

  assert.deepEqual(post(script, { seasonal: { syrup: false } }).seasonal, []);
  assert.deepEqual(get(script).seasonal, []);
});

test('only seasonal items can be switched', () => {
  const { script } = fresh();
  const reply = post(script, { seasonal: { ranch: true, gravy: true, syrup: 'yes' } });
  assert.deepEqual(reply.seasonal, []);
});

test('switching an item off loses nothing: its counts and column stay', () => {
  const { script, spreadsheet } = fresh();
  post(script, { seasonal: { syrup: true } });
  post(script, { opId: opId(), deltas: { syrup: 3 } });
  post(script, { seasonal: { syrup: false } });
  // A tap from an iPad that hasn't heard yet.
  assert.equal(post(script, { opId: opId(), deltas: { syrup: 1 } }).counts.syrup, 4);

  const [header, row] = spreadsheet.getSheetByName('Daily Counts').cells;
  assert.equal(row[header.indexOf('Syrup')], 4);
  assert.equal(row.at(-1), 4);
});

test('a Sheet made when Syrup was a sauce keeps using the same column', () => {
  const { script, spreadsheet } = fresh();
  const header = spreadsheet.getSheetByName('Daily Counts').cells[0];
  header.splice(header.indexOf('Syrup'), 1);
  header.splice(header.indexOf('Buffalo') + 1, 0, 'Syrup');
  post(script, { opId: opId(), deltas: { syrup: 2 } });
  const [after, row] = spreadsheet.getSheetByName('Daily Counts').cells;
  assert.equal(after.filter((l) => l === 'Syrup').length, 1);
  assert.equal(row[after.indexOf('Buffalo') + 1], 2);
});

test('an item added in the app is switched on, counted, totalled and logged', () => {
  const { script, spreadsheet } = fresh();
  const added = post(script, { addSeasonal: '  Peach   Sauce ' });
  assert.equal(added.ok, true);
  assert.deepEqual(added.seasonalItems, [{ id: 'own-peach-sauce', label: 'Peach Sauce' }]);
  assert.deepEqual(added.seasonal, ['own-peach-sauce']);

  // Sent again, or typed again in another case: still the one item.
  assert.deepEqual(post(script, { addSeasonal: 'peach sauce' }).seasonalItems, added.seasonalItems);

  post(script, { opId: opId(), deltas: { ranch: 1, 'own-peach-sauce': 3 } });
  assert.equal(get(script).counts['own-peach-sauce'], 3);
  const [header, row] = spreadsheet.getSheetByName('Daily Counts').cells;
  assert.equal(header.filter((l) => l === 'Peach Sauce').length, 1);
  assert.equal(row[header.indexOf('Peach Sauce')], 3);
  assert.equal(row[header.indexOf('Total')], 4);
  assert.deepEqual(spreadsheet.getSheetByName('Tap Log').cells.at(-1).slice(2), [
    'Seasonal', 'Peach Sauce', 3,
  ]);
});

test('an added item can be switched off, and removed without losing its counts', () => {
  const { script, spreadsheet, clock } = fresh();
  const id = 'own-peach-sauce';
  post(script, { addSeasonal: 'Peach Sauce' });
  post(script, { opId: opId(), deltas: { [id]: 3 } });
  const off = post(script, { seasonal: { [id]: false } });
  assert.deepEqual([off.seasonal, off.seasonalItems.length], [[], 1]);

  const gone = post(script, { removeSeasonal: id });
  assert.deepEqual([gone.seasonal, gone.seasonalItems], [[], []]);
  // A late tap, and somebody else's: the Total still holds all of them.
  post(script, { opId: opId(), deltas: { [id]: 1, ranch: 1 } });
  const [header, row] = spreadsheet.getSheetByName('Daily Counts').cells;
  assert.equal(row[header.indexOf('Peach Sauce')], 4);
  assert.equal(row[header.indexOf('Total')], 5);
  assert.deepEqual(post(script, { seasonal: { [id]: true } }).seasonal, []);

  clock.now += 400 * 24 * 3600 * 1000; // next year it comes back, same column
  assert.deepEqual(post(script, { addSeasonal: 'Peach Sauce' }).seasonal, [id]);
  assert.equal(header.filter((l) => l === 'Peach Sauce').length, 1);
});

test('a tap on an item added seconds ago is not lost to a stale cache', () => {
  const { script, cache } = fresh();
  post(script, { addSeasonal: 'Peach Sauce' });
  // What a poll that began before the item was added can leave behind, in a
  // script run that has never heard of it.
  cache.set('own-items', { value: '[]', until: Infinity });
  delete script.ITEMS['own-peach-sauce'];
  script.ITEM_IDS.pop();
  const reply = post(script, { opId: opId(), deltas: { 'own-peach-sauce': 2 } });
  assert.equal(reply.counts['own-peach-sauce'], 2);
});

test('names that would break the Sheet or clash are refused, with a reason', () => {
  const { script, spreadsheet } = fresh();
  const before = JSON.stringify(spreadsheet.getSheetByName('Daily Counts').cells);
  for (const name of ['=1+1', '+x', '   ', '🍑', '123', 'x'.repeat(25), 'Ranch', 'ranch', 'syrup', 'Total', 'a\u0000b', '<b>']) {
    const reply = post(script, { addSeasonal: name });
    assert.equal(reply.ok, false, name);
    assert.ok(reply.error.length > 10 && !/Error/.test(reply.error), reply.error);
  }
  assert.equal(JSON.stringify(spreadsheet.getSheetByName('Daily Counts').cells), before);
  assert.deepEqual(get(script).seasonalItems, []);
  for (const name of ["Zax's Dip", 'Jalapeño Ranch', 'Salt & Lime', 'constructor']) {
    assert.equal(post(script, { addSeasonal: name }).ok, true, name);
  }
  assert.equal(post(script, { opId: opId(), deltas: { 'own-constructor': 2 } }).counts['own-constructor'], 2);
});

test('no more seasonal items are switched on than fit the screen', () => {
  const { script } = fresh();
  for (let i = 1; i <= 8; i++) assert.equal(post(script, { addSeasonal: `Sauce ${i}` }).ok, true);
  const ninth = post(script, { addSeasonal: 'Sauce 9' });
  assert.match(ninth.error, /Only 8 seasonal items fit/);
  assert.match(post(script, { seasonal: { syrup: true } }).error, /Only 8/);
  assert.equal(get(script).seasonalItems.length, 8); // the ninth wasn't half-added
  post(script, { seasonal: { 'own-sauce-1': false } });
  assert.equal(post(script, { addSeasonal: 'Sauce 9' }).seasonal.length, 8);
});

/** Taps on a run of days, one item a day, and the two tabs they made. */
function tapOn(loaded, days) {
  for (const day of days) {
    loaded.clock.now = Date.parse(`${day}T18:00:00Z`);
    assert.equal(post(loaded.script, { opId: opId(), deltas: { ranch: 2 } }).ok, true);
  }
}
const logDays = ({ spreadsheet }) =>
  spreadsheet.getSheetByName('Tap Log').cells.slice(1).map((r) => r[1]);
const countRows = ({ spreadsheet }) =>
  spreadsheet.getSheetByName('Daily Counts').cells.map((r) => [...r]);

test('log rows over two months old go with the first tap of a day; Daily Counts never changes', () => {
  const loaded = fresh();
  tapOn(loaded, ['2026-10-22', '2026-10-31', '2026-11-02', '2026-12-31']);
  // 22 Oct was still within two months until 22 Dec, so 31 Dec cleared it.
  assert.deepEqual(logDays(loaded), ['2026-10-31', '2026-11-02', '2026-12-31']);

  const before = countRows(loaded);
  tapOn(loaded, ['2027-01-02']);
  assert.deepEqual(logDays(loaded), ['2026-11-02', '2026-12-31', '2027-01-02']);
  const after = countRows(loaded);
  assert.deepEqual(after.slice(0, -1), before);
  assert.deepEqual(
    after.slice(1).map((r) => r[0]),
    ['2026-10-22', '2026-10-31', '2026-11-02', '2026-12-31', '2027-01-02'],
  );
  assert.ok(after.slice(1).every((r) => r.at(-1) === 2));
  assert.equal(loaded.spreadsheet.getSheetByName('Tap Log').cells[0][0], 'Timestamp');
});

test('two months before 30 April is the end of February, not March', () => {
  const loaded = fresh();
  tapOn(loaded, ['2027-02-27', '2027-03-01', '2027-04-30']);
  assert.deepEqual(logDays(loaded), ['2027-03-01', '2027-04-30']);
});

test('a log somebody sorted or typed in is still tidied, without losing anything recent', () => {
  const loaded = fresh();
  tapOn(loaded, ['2026-10-22', '2026-11-20', '2026-12-10']);
  const log = loaded.spreadsheet.getSheetByName('Tap Log');
  log.cells.splice(1, 3, ...log.cells.slice(1).reverse(), ['a note', '', '', '', '']);
  tapOn(loaded, ['2027-01-04']);
  assert.deepEqual(logDays(loaded), ['2026-11-20', '2026-12-10', '2027-01-04', '']);
  assert.equal(log.cells.at(-1)[0], 'a note');
});

test('a tidy that fails never costs a tap', () => {
  const loaded = fresh();
  tapOn(loaded, ['2026-10-22']);
  loaded.spreadsheet.getSheetByName('Tap Log').deleteRows = () => {
    throw new Error('no');
  };
  tapOn(loaded, ['2027-01-04']);
  assert.equal(get(loaded.script).counts.ranch, 2);
  assert.equal(logDays(loaded).length, 2);
});

test('the item list in the app and in the script match exactly', () => {
  const { script } = loadScript();
  const fromScript = [];
  for (const category of script.CATEGORIES) {
    for (const [id, label] of category.items) fromScript.push(`${category.label}|${id}|${label}`);
  }

  // Read src/items.ts as text rather than importing it, so this needs no
  // TypeScript build.
  const source = readFileSync(new URL('../src/items.ts', import.meta.url), 'utf8');
  const fromApp = [];
  let category = null;
  for (const line of source.split('\n')) {
    const cat = line.match(/^\s+label: '(.+)',$/);
    if (cat) category = cat[1];
    const item = line.match(/\{ id: '([^']+)', label: '([^']+)' \}/);
    if (item) fromApp.push(`${category}|${item[1]}|${item[2]}`);
  }

  assert.deepEqual(fromApp, fromScript);
});

test('every item has an icon, and every icon an item', () => {
  const items = [...readFileSync(new URL('../src/items.ts', import.meta.url), 'utf8')
    .matchAll(/\{ id: '([^']+)', label: '[^']+' \}/g)].map((m) => m[1]);

  // The keys of ICONS in src/icons.ts: the lines indented by exactly two
  // spaces inside it.
  const source = readFileSync(new URL('../src/icons.ts', import.meta.url), 'utf8');
  const block = source.slice(source.indexOf('export const ICONS'));
  const icons = [...block.matchAll(/^ {2}'?([a-z-]+)'?: /gm)].map((m) => m[1]);

  assert.deepEqual([...icons].sort(), [...items].sort());
});

test('the file starts and ends with the markers people check after pasting', () => {
  const lines = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8')
    .trimEnd()
    .split('\n');
  assert.match(lines[0], /^\/\/ ===== START OF Code\.gs/);
  assert.match(lines.at(-1), /^\/\/ ===== END OF Code\.gs/);
});

test('a paste missing the top of the file says so in plain words', () => {
  const lines = readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8').split('\n');
  const firstSetting = lines.findIndex((l) => l.startsWith('var TIME_ZONE')) + 1;
  let checked = 0;

  // Try a paste that starts at every single line of the file.
  for (let fromLine = 1; fromLine <= lines.length; fromLine++) {
    let script;
    try {
      ({ script } = loadScript({ fromLine }));
    } catch (err) {
      // Cut mid-statement: the editor refuses to save it, and says where.
      assert.equal(err.name, 'SyntaxError', `paste from line ${fromLine}: ${err.message}`);
      continue;
    }
    if (typeof script.setup !== 'function') continue; // nothing to run

    let message = null;
    try {
      script.setup();
    } catch (err) {
      message = String(err.message);
    }

    if (fromLine <= firstSetting) {
      assert.equal(message, null, `paste from line ${fromLine} should work`);
    } else {
      checked++;
      assert.match(message ?? '', /Only part of Code\.gs was pasted/, `paste from line ${fromLine}`);
      if (typeof script.doGet === 'function') {
        assert.match(
          String(script.doGet({ parameter: {} }).getContent()),
          /Only part of Code\.gs was pasted/,
        );
      }
    }
  }
  assert.ok(checked > 20);
});
