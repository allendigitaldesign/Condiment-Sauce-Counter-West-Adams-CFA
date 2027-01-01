// ===== START OF Code.gs (Sauce Counter) =====
// Paste ALL of this file into the Sheet's Apps Script editor: from this line
// down to the "END OF Code.gs" line at the very bottom. See README, Step 1.

var TIME_ZONE = 'America/Los_Angeles';
var COUNTS_SHEET = 'Daily Counts';
var LOG_SHEET = 'Tap Log';
var MAX_SEASONAL_ON = 8; // as many as fit on an iPad mini without scrolling
var MAX_OWN_ITEMS = 60; // names typed into the app, removed ones included
var KEEP_LOG_MONTHS = 2; // older Tap Log rows are deleted; Daily Counts is kept forever

/**
 * Everything the store counts, apart from seasonal items added in the app
 * (see loadOwnItems). This list is written TWICE: here, and in
 * `src/items.ts` in the app. The ids must match exactly. If one changes,
 * change both, then run `npm test`, which compares them.
 *
 * The Sheet finds its columns by these labels, so renaming a label here
 * starts a fresh column for it rather than overwriting the old one.
 */
var CATEGORIES = [
  {
    label: 'Sauces',
    items: [
      ['cfa-sauce', 'CFA Sauce'],
      ['spicy-cfa-sauce', 'Spicy CFA Sauce'],
      ['ranch', 'Ranch'],
      ['bbq', 'BBQ'],
      ['polynesian', 'Polynesian'],
      ['sriracha', 'Sriracha'],
      ['honey-mustard', 'Honey Mustard'],
      ['buffalo', 'Buffalo'],
    ],
  },
  {
    label: 'Dressings',
    items: [
      ['avocado-lime-ranch', 'Avocado Lime Ranch'],
      ['garden-herb-ranch', 'Garden & Herb Ranch'],
      ['ff-honey-mustard', 'FF Honey Mustard'],
      ['light-balsamic', 'Light Balsamic'],
      ['light-italian', 'Light Italian'],
      ['zesty-apple-cider', 'Zesty Apple Cider'],
      ['creamy-salsa', 'Creamy Salsa'],
    ],
  },
  {
    label: 'Seasonal',
    seasonal: true, // hidden in the app until switched on there
    items: [
      ['syrup', 'Syrup'],
    ],
  },
  {
    label: 'Condiments',
    items: [
      ['ketchup', 'Ketchup'],
      ['mayo', 'Mayo'],
      ['mustard', 'Mustard'],
      ['grape-jelly', 'Grape Jelly'],
      ['strawberry-jelly', 'Strawberry Jelly'],
      ['honey', 'Honey'],
      ['texas-pete', 'Texas Pete'],
      ['salsa', 'Salsa'],
      ['honey-roasted-bbq', 'Honey Roasted BBQ'],
      ['salt', 'Salt'],
      ['pepper', 'Pepper'],
    ],
  },
  {
    label: 'Coffee Condiments',
    items: [
      ['half-and-half', 'Half & Half'],
      ['french-vanilla', 'French Vanilla'],
      ['sugar', 'Sugar'],
      ['splenda', 'Splenda'],
    ],
  },
  {
    label: 'Utensils',
    items: [
      ['forks', 'Forks'],
      ['knives', 'Knives'],
      ['spoons', 'Spoons'],
    ],
  },
];

/** id → { label, category, seasonal }, built once from the list above. */
var ITEMS =
  typeof CATEGORIES === 'undefined'
    ? {} // only part of the file was pasted — checkWholeFilePasted_ says so
    : (function () {
        var out = {};
        CATEGORIES.forEach(function (category) {
          category.items.forEach(function (pair) {
            out[pair[0]] = {
              label: pair[1],
              category: category.label,
              seasonal: !!category.seasonal,
            };
          });
        });
        return out;
      })();

var ITEM_IDS = typeof ITEMS === 'undefined' ? [] : Object.keys(ITEMS);

/**
 * HOW IT WORKS
 *
 * Paste this whole file into the Sheet's Apps Script editor (Extensions →
 * Apps Script), run `setup` once, then deploy it as a web app. The README has
 * the clicks. Every device using the app talks to the web app address;
 * nothing else is needed.
 *
 * WHAT IT KEEPS
 *
 *   Daily Counts  one row per day, one column per item, plus a Total. The row
 *                 for a day appears the first time anyone taps that day.
 *   Tap Log       every change as it arrives — when, which item, how many —
 *                 so a correction can always be traced. Rows older than
 *                 KEEP_LOG_MONTHS are deleted with the first tap of each day.
 *
 * Every device using the app — any number of iPads or phones — counts into
 * the same numbers. None of them is told apart.
 *
 * THREE THINGS IT IS CAREFUL ABOUT
 *
 *  1. Two devices tapping at the same moment. Every write happens inside the
 *     script lock, so one waits for the other instead of both reading "12",
 *     both adding one, and both writing "13".
 *  2. A tap sent twice. An iPad whose wifi drops mid-send cannot know whether
 *     the Sheet got it, so it sends again. Each batch carries an id, and an id
 *     seen in the last six hours is answered without being counted again.
 *  3. Which day it is. Days are worked out in America/Los_Angeles, never UTC,
 *     so a late close isn't counted as tomorrow.
 */

/* --- The web app ---------------------------------------------------------- */

/** GET ?date=YYYY-MM-DD → that day's counts (today if no date is given). */
function doGet(e) {
  var params = (e && e.parameter) || {};
  return respond(function () {
    return describeDay(dayFrom(params.date));
  });
}

function describeDay(day) {
  return {
    date: day,
    today: today(),
    counts: readDay(day),
    seasonal: readSeasonal(),
    seasonalItems: listOwnItems(),
    sheetUrl: SpreadsheetApp.getActiveSpreadsheet().getUrl(),
  };
}

/**
 * POST { opId, date, deltas: { itemId: n } } → that day's counts
 * after the change.
 *
 * POST { seasonal: { itemId: true | false } } → today, after switching a
 * seasonal item on or off for every device.
 *
 * POST { addSeasonal: 'Peach Sauce' } or { removeSeasonal: itemId } → today,
 * after adding a new seasonal item or taking one off the list.
 *
 * Sent as text/plain rather than JSON on purpose: a JSON content type makes
 * the browser ask permission first (a CORS "preflight"), and Apps Script has
 * no way to answer that, so the request would never be sent at all.
 */
function doPost(e) {
  return respond(function () {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.seasonal) return switchSeasonal(body.seasonal);
    if (body.addSeasonal) return addSeasonal(body.addSeasonal);
    if (body.removeSeasonal) return removeSeasonal(body.removeSeasonal);
    return applyBatch(body);
  }, true);
}

function respond(work, isChange) {
  var out;
  try {
    checkWholeFilePasted_();
    loadOwnItems(isChange);
    out = work();
    out.ok = true;
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

/* --- Counting ------------------------------------------------------------- */

function applyBatch(body) {
  var opId = String(body.opId || '');
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(opId)) throw new Error('Missing or malformed opId');

  var day = dayFrom(body.date);
  var deltas = cleanDeltas(body.deltas);

  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    var cache = CacheService.getScriptCache();
    if (cache.get('op:' + opId)) {
      return { date: day, today: today(), counts: readDay(day, true), duplicate: true };
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ensureCountsSheet(ss);
    var columns = columnMap(sheet);
    var rowsBefore = sheet.getLastRow();
    var row = findOrAddRow(sheet, day);
    var width = sheet.getLastColumn();
    var values = sheet.getRange(row, 1, 1, width).getValues()[0];

    var applied = [];
    ITEM_IDS.forEach(function (id) {
      var change = deltas[id];
      if (!change) return;
      var index = columns[ITEMS[id].label] - 1;
      var before = toCount(values[index]);
      // Never below zero. A "−" pressed on an item nobody else has counted yet
      // simply does nothing, and the log records only what really changed.
      var after = Math.max(0, before + change);
      if (after === before) return;
      values[index] = after;
      applied.push([id, after - before]);
    });

    var counts = countsFromRow(values, columns);
    values[columns.Total - 1] = sumCounts(counts);
    sheet.getRange(row, 1, 1, width).setValues([values]);

    if (applied.length) logChanges(ss, day, applied);

    SpreadsheetApp.flush();
    cache.put('op:' + opId, '1', 21600); // six hours — the longest the cache allows
    cache.put('day:' + day, JSON.stringify(counts), 20);

    // A new row means the first tap of a day. Last of all, and never allowed
    // to fail the batch: the taps above are already saved.
    if (row > rowsBefore) {
      try {
        tidyLog(ss);
      } catch (err) {
        console.error('Could not tidy the Tap Log: ' + err); // tomorrow tries again
      }
    }

    return { date: day, today: today(), counts: counts };
  } finally {
    lock.releaseLock();
  }
}

/** Keeps only known items and whole numbers, and refuses anything wild. */
function cleanDeltas(raw) {
  var out = {};
  if (!raw || typeof raw !== 'object') return out;
  ITEM_IDS.forEach(function (id) {
    var n = Number(raw[id]);
    if (!isFinite(n)) return;
    n = Math.round(n);
    if (n === 0) return;
    if (Math.abs(n) > 500) throw new Error('Change for ' + id + ' is too large');
    out[id] = n;
  });
  return out;
}

/**
 * One day's counts, from a short-lived cache when there is one.
 *
 * Every device asks every few seconds, and reading the Sheet is the slow part.
 * Twenty seconds is short enough that a number typed into the Sheet by hand
 * shows on the iPads almost straight away, and every tap refreshes it anyway.
 */
function readDay(day, skipCache) {
  var cache = CacheService.getScriptCache();
  if (!skipCache) {
    var hit = cache.get('day:' + day);
    if (hit) return JSON.parse(hit);
  }

  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(COUNTS_SHEET);
  var counts = emptyCounts();
  if (sheet) {
    var row = findRow(sheet, day);
    if (row) {
      var values = sheet.getRange(row, 1, 1, sheet.getLastColumn()).getValues()[0];
      counts = countsFromRow(values, columnMap(sheet));
    }
  }

  cache.put('day:' + day, JSON.stringify(counts), 20);
  return counts;
}

function emptyCounts() {
  var out = {};
  ITEM_IDS.forEach(function (id) {
    out[id] = 0;
  });
  return out;
}

function countsFromRow(values, columns) {
  var out = {};
  ITEM_IDS.forEach(function (id) {
    out[id] = toCount(values[columns[ITEMS[id].label] - 1]);
  });
  return out;
}

function sumCounts(counts) {
  return ITEM_IDS.reduce(function (total, id) {
    return total + counts[id];
  }, 0);
}

function toCount(value) {
  var n = Number(value);
  return isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/* --- Seasonal items ------------------------------------------------------- */

/**
 * The ids of the seasonal items switched on right now. Kept in the script's
 * own properties, so the choice lasts until someone changes it.
 *
 * This only decides what the app shows. A tap on an item that has just been
 * switched off is still counted, and its column in the Sheet always stays.
 *
 * Cached because Google limits how often properties can be read in a day, and
 * every device asks every few seconds.
 */
function readSeasonal() {
  var cache = CacheService.getScriptCache();
  var saved = cache.get('seasonal');
  if (!saved) {
    saved = PropertiesService.getScriptProperties().getProperty('seasonal') || '[]';
    cache.put('seasonal', saved, 20);
  }
  return JSON.parse(saved).filter(function (id) {
    return ITEMS[id] && ITEMS[id].seasonal && !ITEMS[id].removed;
  });
}

function switchSeasonal(changes) {
  return changeSeasonal(function (on) {
    return ITEM_IDS.filter(function (id) {
      if (!ITEMS[id].seasonal || ITEMS[id].removed) return false;
      return typeof changes[id] === 'boolean' ? changes[id] : on.indexOf(id) !== -1;
    });
  });
}

/** Works out a new list of what is switched on, and saves it, inside the lock. */
function changeSeasonal(work) {
  var lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    // Again, now that nobody else can be halfway through changing them.
    loadOwnItems(true);
    var store = PropertiesService.getScriptProperties();
    var on = JSON.parse(store.getProperty('seasonal') || '[]');
    var next = work(on);
    if (next.length > MAX_SEASONAL_ON && next.length > on.length) {
      throw new Error(
        'Only ' + MAX_SEASONAL_ON + ' seasonal items fit on the counter at once. Switch one off first.',
      );
    }
    var saved = JSON.stringify(next);
    store.setProperty('seasonal', saved);
    CacheService.getScriptCache().put('seasonal', saved, 20);
  } finally {
    lock.releaseLock();
  }
  return describeDay(today());
}

/* --- Seasonal items added in the app -------------------------------------- */

/**
 * Besides the items in CATEGORIES, seasonal items can be added by typing a
 * name into the app. Those are kept in the script's properties, as
 * [{ id, label, removed }], and join ITEMS at the start of every request, so
 * from there on they are counted, totalled and logged like any other.
 *
 * Removing one only marks it `removed`. It has to stay known, or the counts
 * already in its column would drop out of that day's Total. Adding the same
 * name again brings it back, column and all.
 */
function loadOwnItems(fresh) {
  var cache = CacheService.getScriptCache();
  // A change never trusts the cache: a tap on an item added seconds ago
  // would look like an unknown item and be dropped.
  var saved = fresh ? null : cache.get('own-items');
  if (!saved) {
    saved = PropertiesService.getScriptProperties().getProperty('own-items') || '[]';
    cache.put('own-items', saved, 20);
  }
  var own = JSON.parse(saved);
  own.forEach(registerOwnItem);
  return own;
}

function registerOwnItem(item) {
  ITEMS[item.id] = {
    label: item.label,
    category: 'Seasonal',
    seasonal: true,
    own: true,
    removed: !!item.removed,
  };
  if (ITEM_IDS.indexOf(item.id) === -1) ITEM_IDS.push(item.id);
}

function saveOwnItems(own) {
  var saved = JSON.stringify(own);
  PropertiesService.getScriptProperties().setProperty('own-items', saved);
  CacheService.getScriptCache().put('own-items', saved, 20);
  own.forEach(registerOwnItem);
}

/** The ones the app lists: added there, and not removed since. */
function listOwnItems() {
  return ITEM_IDS.filter(function (id) {
    return ITEMS[id].own && !ITEMS[id].removed;
  }).map(function (id) {
    return { id: id, label: ITEMS[id].label };
  });
}

/** Adds an item and switches it on. Sent twice, it is still added once. */
function addSeasonal(name) {
  var label = cleanLabel(name);
  var id = ownItemId(label);

  return changeSeasonal(function (on) {
    if (on.indexOf(id) !== -1) return on;
    if (on.length >= MAX_SEASONAL_ON) return on.concat(id); // refused by changeSeasonal

    var own = loadOwnItems(true);
    var known = own.filter(function (item) {
      return item.id === id;
    })[0];
    if (known) {
      delete known.removed;
    } else {
      if (own.length >= MAX_OWN_ITEMS) {
        throw new Error('The list is full: ' + MAX_OWN_ITEMS + ' new items is the most it can hold.');
      }
      own.push({ id: id, label: label });
    }
    saveOwnItems(own);
    // Its column now, while nobody else can be adding one, rather than when
    // two iPads first ask about it at the same moment.
    columnMap(ensureCountsSheet(SpreadsheetApp.getActiveSpreadsheet()));
    return on.concat(id);
  });
}

function removeSeasonal(id) {
  return changeSeasonal(function (on) {
    var own = loadOwnItems(true);
    own.forEach(function (item) {
      if (item.id === id) item.removed = true;
    });
    saveOwnItems(own);
    return on.filter(function (other) {
      return !ITEMS[other] || !ITEMS[other].removed;
    });
  });
}

/**
 * A typed-in name becomes a heading in the Sheet, so it has to start with a
 * letter or number: one starting with "=" would be a formula.
 */
function cleanLabel(name) {
  var label = String(name).replace(/\s+/g, ' ').trim();
  if (!label) throw new Error('Type a name first.');
  if (label.length > 24) throw new Error('That name is too long. 24 letters is the most that fits.');
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’.,()%+!/-]*$/u.test(label) || !/[a-z]/i.test(label)) {
    throw new Error('Use letters and numbers for the name.');
  }

  var wanted = label.toLowerCase();
  var taken = ['date', 'total'].indexOf(wanted) !== -1;
  ITEM_IDS.forEach(function (id) {
    if (!ITEMS[id].own && ITEMS[id].label.toLowerCase() === wanted) taken = true;
  });
  if (taken) throw new Error('"' + label + '" is already used in the Sheet. Pick another name.');
  return label;
}

/** "Peach Sauce" → "own-peach-sauce", so the same name is always the same item. */
function ownItemId(label) {
  return 'own-' + label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/* --- Days ----------------------------------------------------------------- */

function today() {
  return Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd');
}

/**
 * The day a request is about. An iPad that was offline at closing sends last
 * night's taps the next morning, labelled with last night's date, and they
 * belong there. Anything malformed, or more than a day in the future (a clock
 * set wrong), is treated as today.
 */
function dayFrom(value) {
  var now = today();
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return now;
  var tomorrow = Utilities.formatDate(new Date(Date.now() + 86400000), TIME_ZONE, 'yyyy-MM-dd');
  return value > tomorrow ? now : value;
}

/* --- The sheets themselves ------------------------------------------------ */

function headerLabels() {
  var labels = ['Date'];
  CATEGORIES.forEach(function (category) {
    category.items.forEach(function (pair) {
      labels.push(pair[1]);
    });
  });
  labels.push('Total');
  return labels;
}

function ensureCountsSheet(ss) {
  var sheet = ss.getSheetByName(COUNTS_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(COUNTS_SHEET);
    var labels = headerLabels();
    sheet.getRange(1, 1, 1, labels.length).setValues([labels]);
    styleHeader(sheet, labels.length);
  }
  return sheet;
}

function ensureLogSheet(ss) {
  var sheet = ss.getSheetByName(LOG_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(LOG_SHEET);
    var labels = ['Timestamp', 'Date', 'Category', 'Item', 'Change'];
    sheet.getRange(1, 1, 1, labels.length).setValues([labels]);
    styleHeader(sheet, labels.length);
  }
  return sheet;
}

function styleHeader(sheet, width) {
  sheet
    .getRange(1, 1, 1, width)
    .setFontWeight('bold')
    .setBackground('#E51636')
    .setFontColor('#FFFFFF');
  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(1);
}

/**
 * Header label → column number. Any item missing from the header (one added
 * to the list since the Sheet was made) gets a new column on the end, so
 * adding an item never needs anyone to touch the Sheet.
 */
function columnMap(sheet) {
  var width = sheet.getLastColumn();
  var header = sheet.getRange(1, 1, 1, width).getValues()[0];
  var map = Object.create(null);
  header.forEach(function (label, i) {
    if (label !== '' && map[label] === undefined) map[label] = i + 1;
  });

  var wanted = ITEM_IDS.map(function (id) {
    return ITEMS[id].label;
  }).concat(['Total']);
  wanted.forEach(function (label) {
    if (map[label] !== undefined) return;
    width += 1;
    if (width > sheet.getMaxColumns()) sheet.insertColumnAfter(sheet.getMaxColumns());
    // Text, so a name like "May 1" isn't turned into a date and lost.
    sheet.getRange(1, width).setNumberFormat('@').setValue(label);
    map[label] = width;
  });

  return map;
}

/** The row holding `day`, or 0. Dates are kept as plain text, never Sheets dates. */
function findRow(sheet, day) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  var dates = sheet.getRange(2, 1, last - 1, 1).getDisplayValues();
  // Newest rows are at the bottom, and today is nearly always what is asked for.
  for (var i = dates.length - 1; i >= 0; i--) {
    if (dates[i][0] === day) return i + 2;
  }
  return 0;
}

function findOrAddRow(sheet, day) {
  var row = findRow(sheet, day);
  if (row) return row;

  row = sheet.getLastRow() + 1;
  var cell = sheet.getRange(row, 1);
  // Text, so Sheets doesn't turn "2026-10-21" into a date and display it as
  // "10/21/2026" — which would then never match the day we look for.
  cell.setNumberFormat('@');
  cell.setValue(day);
  var width = sheet.getLastColumn();
  var zeros = [];
  for (var c = 2; c <= width; c++) zeros.push(0);
  if (zeros.length) sheet.getRange(row, 2, 1, zeros.length).setValues([zeros]);
  return row;
}

function logChanges(ss, day, applied) {
  var sheet = ensureLogSheet(ss);
  var now = new Date();
  var rows = applied.map(function (entry) {
    var item = ITEMS[entry[0]];
    return [now, day, item.category, item.label, entry[1]];
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, 5).setValues(rows);
}

/**
 * Deletes Tap Log rows older than KEEP_LOG_MONTHS. Only ever touches the Tap
 * Log: Daily Counts holds its own numbers and doesn't depend on these rows.
 *
 * Run from the first tap of the day rather than a timed trigger, which would
 * need another Google permission and a second thing to set up.
 */
function tidyLog(ss) {
  var sheet = ss.getSheetByName(LOG_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return;

  var cutoff = monthsAgo(KEEP_LOG_MONTHS);
  var found = oldLogRows(sheet, cutoff);
  if (found.total > found.atTop) {
    // Somebody sorted the log another way. Put it back in time order, so the
    // old rows are together at the top.
    sheet
      .getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn())
      .sort({ column: 1, ascending: true });
    found = oldLogRows(sheet, cutoff);
  }
  if (found.atTop) sheet.deleteRows(2, found.atTop);
}

/** How many log rows are older than `cutoff`, and how many of those lead the list. */
function oldLogRows(sheet, cutoff) {
  var stamps = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  var total = 0;
  var atTop = 0;
  stamps.forEach(function (line, i) {
    var stamp = line[0];
    // Anything that isn't a time (a note typed in by hand) is left alone.
    if (Object.prototype.toString.call(stamp) !== '[object Date]') return;
    if (stamp.getTime() >= cutoff.getTime()) return;
    total += 1;
    if (atTop === i) atTop += 1;
  });
  return { total: total, atTop: atTop };
}

function monthsAgo(months) {
  var date = new Date();
  var day = date.getDate();
  date.setMonth(date.getMonth() - months);
  // 30 April less two months is "30 February", which rolls into March.
  if (date.getDate() !== day) date.setDate(0);
  return date;
}

/* --- Set up, run once by hand --------------------------------------------- */

/**
 * Builds both tabs with their headings. Safe to run again at any time: it
 * never touches a count, and only adds headings that are missing.
 */
function setup() {
  checkWholeFilePasted_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.setSpreadsheetTimeZone(TIME_ZONE);
  var counts = ensureCountsSheet(ss);
  columnMap(counts);
  ensureLogSheet(ss);

  // A brand-new spreadsheet comes with an empty "Sheet1"; tidy it away.
  var blank = ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);
}

/** Adds a "Counter" menu to the Sheet so setup can be re-run without the editor. */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Counter')
    .addItem('Set up / repair the tabs', 'setup')
    .addToUi();
}

/**
 * Kept at the very bottom on purpose: any paste that reaches `setup` also
 * reaches this, so the check is there whenever it is needed.
 *
 * Stops with a plain message if the top of this file didn't make it into the
 * editor. Copying a long file — especially on an iPad — easily drops its first
 * lines, and the error Google shows for that ("TIME_ZONE is not defined")
 * says nothing about what actually went wrong.
 *
 * `typeof` is used because it is the one way to ask about a name that may
 * never have been declared without that question itself being the error.
 */
function checkWholeFilePasted_() {
  if (
    typeof TIME_ZONE === 'undefined' ||
    typeof COUNTS_SHEET === 'undefined' ||
    typeof LOG_SHEET === 'undefined' ||
    typeof CATEGORIES === 'undefined' ||
    typeof ITEMS === 'undefined' ||
    typeof ITEM_IDS === 'undefined' ||
    ITEM_IDS.length === 0
  ) {
    throw new Error(
      'Only part of Code.gs was pasted. Delete everything in this editor, paste the ' +
        'whole file again (it starts with "===== START OF Code.gs" and ends with ' +
        '"===== END OF Code.gs"), press Save, and run setup again.',
    );
  }
}

// ===== END OF Code.gs — if you can see this, everything was pasted =====
