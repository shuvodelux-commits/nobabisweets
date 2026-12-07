/**
 * Database.gs
 * ---------------------------------------------------------------------
 * Thin data-access layer over Google Sheets. Every other module goes
 * through these helpers instead of calling SpreadsheetApp directly, so
 * reads/writes stay batched, header handling stays consistent, and every
 * module reuses the same few primitives instead of re-implementing sheet
 * plumbing.
 * ---------------------------------------------------------------------
 */

var SHEET_OBJ_CACHE_ = {};
var SHEET_ROW_CACHE_ = {};
var SHEET_HEADER_CACHE_ = {};
var SHEET_RAWHEADER_CACHE_ = {};

const PHONE_TEXT_COLUMNS_ = {
  CUSTOMERS: ['Phone'],
  SUPPLIERS: ['Phone'],
  VENDORS: ['Phone'],
  EXPENSE_PAYEES: ['Phone'],
  FINANCE_PERSONS: ['Phone'],
  SALES: ['Customer Phone'],
  SALES_DRAFTS: ['Customer Phone'],
  SALES_RETURN: ['Customer Phone'],
  USERS: ['Mobile Number'],
  SESSIONS: ['Mobile Number'],
  DELETE_LOG: ['Deleted By Mobile']
};
const PHONE_SETTING_KEYS_ = { 'Phone': true, 'Phone 1': true, 'Phone 2': true };

function isPhoneTextColumn_(sheetKey, header) {
  const columns = PHONE_TEXT_COLUMNS_[sheetKey] || [];
  return columns.indexOf(header) !== -1;
}

function normalizeSheetValueForRead_(sheetKey, header, value) {
  const serialized = serializeCellValue_(value);
  return isPhoneTextColumn_(sheetKey, header) ? normalizePhoneDisplay_(serialized) : serialized;
}

function normalizeSheetValueForWrite_(sheetKey, header, value) {
  if (value === undefined || value === null) return '';
  return isPhoneTextColumn_(sheetKey, header) ? normalizePhoneDisplay_(value) : value;
}

function ensurePhoneTextColumnFormats_(sheetKey, sheet, headers) {
  const columns = PHONE_TEXT_COLUMNS_[sheetKey] || [];
  if (!columns.length) return;
  const props = PropertiesService.getScriptProperties();
  const propKey = 'db:phone-text-format:v1:' + sheetKey;
  if (props.getProperty(propKey) === '1') return;

  const rows = Math.max(1, sheet.getMaxRows() - 1);
  columns.forEach(function (header) {
    const col = headers.indexOf(header);
    if (col !== -1) sheet.getRange(2, col + 1, rows, 1).setNumberFormat('@');
  });
  props.setProperty(propKey, '1');
}

const CROSS_REQUEST_CACHE_SECONDS_ = 30;
const COMPRESSED_CACHE_SHEETS_ = {};
const DERIVED_CACHE_SECONDS_ = 30;
const DERIVED_CACHE_KEYS_ = {
  PROFIT: 'db:v2:derived:profit:',
  INVENTORY_VALUE: 'db:v2:derived:inventory-value',
  DAYBOOK: 'db:v2:derived:daybook:'
};
const CROSS_REQUEST_CACHE_SHEETS_ = {
  SETTINGS: true,
  ROLES: true,
  PRODUCT_CATEGORIES: true,
  PRODUCT_UNITS: true,
  EXPENSE_CATEGORIES: true
};
var DERIVED_GEN_SEQ_ = 0;

function nextDerivedCacheGeneration_(genKey) {
  DERIVED_GEN_SEQ_++;
  const cache = CacheService.getScriptCache();
  const prev = Number(cache.get(genKey) || '0') || 0;
  const nowMs = Date.now();
  const next = Math.max(nowMs, prev + 1, DERIVED_GEN_SEQ_);
  cache.put(genKey, String(next), DERIVED_CACHE_SECONDS_);
  return String(next);
}

function crossRequestCacheKey_(sheetKey) { return 'db:v3:' + sheetKey; }
function crossRequestRowsGet_(sheetKey) {
  if (!CROSS_REQUEST_CACHE_SHEETS_[sheetKey] && !COMPRESSED_CACHE_SHEETS_[sheetKey]) return null;
  try {
    const raw = CacheService.getScriptCache().get(crossRequestCacheKey_(sheetKey));
    if (!raw) return null;
    if (raw.indexOf('gz1:') === 0) {
      const bytes = Utilities.base64Decode(raw.slice(4));
      const text = Utilities.ungzip(Utilities.newBlob(bytes)).getDataAsString();
      return JSON.parse(text);
    }
    return JSON.parse(raw);
  } catch (e) { return null; }
}
function crossRequestRowsPut_(sheetKey, rows) {
  if (!CROSS_REQUEST_CACHE_SHEETS_[sheetKey] && !COMPRESSED_CACHE_SHEETS_[sheetKey]) return;
  try {
    const raw = JSON.stringify(rows);
    if (CROSS_REQUEST_CACHE_SHEETS_[sheetKey] && raw.length <= 90000) {
      CacheService.getScriptCache().put(crossRequestCacheKey_(sheetKey), raw, CROSS_REQUEST_CACHE_SECONDS_);
      return;
    }
    if (COMPRESSED_CACHE_SHEETS_[sheetKey]) {
      const encoded = Utilities.base64Encode(Utilities.gzip(Utilities.newBlob(raw)).getBytes());
      if (encoded.length <= 90000) {
        CacheService.getScriptCache().put(crossRequestCacheKey_(sheetKey), 'gz1:' + encoded, CROSS_REQUEST_CACHE_SECONDS_);
      }
    }
  } catch (e) { /* fall back to sheet reads */ }
}

function invalidateDerivedCachesForSheet_(sheetKey) {
  const cache = CacheService.getScriptCache();
  try {
    if ({
      SALES: true, SALE_ITEMS: true, SALE_ITEM_LOTS: true, VENDOR_SOURCING: true,
      SALES_RETURN: true, SALES_RETURN_ITEMS: true,
      PURCHASES: true, PURCHASE_ITEMS: true, PURCHASE_RETURN: true, PURCHASE_RETURN_ITEMS: true,
      EXPENSES: true, CUSTOMER_LEDGER: true, SUPPLIER_LEDGER: true,
      DAMAGE_LOGS: true
    }[sheetKey]) {
      nextDerivedCacheGeneration_('db:v2:derived:generation:profit');
    }
    if (sheetKey === 'STOCK_LOTS' || sheetKey === 'PRODUCTS') {
      cache.remove(DERIVED_CACHE_KEYS_.INVENTORY_VALUE);
    }
    if ({
      SALES: true, PURCHASES: true, EXPENSES: true, SALES_RETURN: true, PURCHASE_RETURN: true,
      CUSTOMER_LEDGER: true, SUPPLIER_LEDGER: true, VENDOR_LEDGER: true,
      FINANCE_TRANSACTIONS: true, CASH_BOOK: true, BANK_BOOK: true, BANK_TRANSFERS: true,
      STOCK_MOVEMENT: true,
      FACTORY_MILK_PURCHASES: true, FACTORY_SWEET_BATCHES: true, FACTORY_DOI_BATCHES: true,
      FACTORY_DISPATCHES: true, DAMAGE_LOGS: true, GWALA_DADON: true
    }[sheetKey]) {
      nextDerivedCacheGeneration_('db:v2:derived:generation:daybook');
    }
  } catch (e) {}
}

function invalidateSheetCache_(sheetKey) {
  if (sheetKey) {
    delete SHEET_ROW_CACHE_[sheetKey];
    delete SHEET_HEADER_CACHE_[sheetKey];
    delete SHEET_RAWHEADER_CACHE_[sheetKey];
    try { CacheService.getScriptCache().remove(crossRequestCacheKey_(sheetKey)); } catch (e) {}
    invalidateDerivedCachesForSheet_(sheetKey);
  } else {
    SHEET_ROW_CACHE_ = {};
    SHEET_HEADER_CACHE_ = {};
    SHEET_RAWHEADER_CACHE_ = {};
    SHEET_OBJ_CACHE_ = {};
    try {
      Object.keys(CROSS_REQUEST_CACHE_SHEETS_).concat(Object.keys(COMPRESSED_CACHE_SHEETS_)).forEach(function (k) {
        CacheService.getScriptCache().remove(crossRequestCacheKey_(k));
      });
      CacheService.getScriptCache().remove(DERIVED_CACHE_KEYS_.INVENTORY_VALUE);
      nextDerivedCacheGeneration_('db:v2:derived:generation:profit');
      nextDerivedCacheGeneration_('db:v2:derived:generation:daybook');
    } catch (e) {}
  }
}

function getSpreadsheet_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet_(sheetKey) {
  if (SHEET_OBJ_CACHE_[sheetKey]) return SHEET_OBJ_CACHE_[sheetKey];

  const name = CONFIG.SHEETS[sheetKey];
  const headers = CONFIG.HEADERS[sheetKey];
  if (!name) throw new Error('Unknown sheet key: ' + sheetKey);

  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    if (headers && headers.length) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, headers.length)
        .setFontWeight('bold')
        .setBackground('#eaf1ff');
      sheet.autoResizeColumns(1, headers.length);
    }
  }
  SHEET_OBJ_CACHE_[sheetKey] = sheet;
  return sheet;
}

function readRawHeaders_(sheetKey) {
  if (SHEET_RAWHEADER_CACHE_[sheetKey]) return SHEET_RAWHEADER_CACHE_[sheetKey];
  const sheet = getSheet_(sheetKey);
  const lastCol = sheet.getLastColumn();
  const raw = lastCol > 0 ? sheet.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  SHEET_RAWHEADER_CACHE_[sheetKey] = raw;
  return raw;
}

function getAllRows_(sheetKey) {
  if (SHEET_ROW_CACHE_[sheetKey]) return SHEET_ROW_CACHE_[sheetKey];

  const crossCached = crossRequestRowsGet_(sheetKey);
  if (crossCached) {
    SHEET_ROW_CACHE_[sheetKey] = crossCached;
    return crossCached;
  }

  const sheet = getSheet_(sheetKey);
  const headers = readRawHeaders_(sheetKey);
  const lastRow = sheet.getLastRow();
  const lastCol = headers.length;
  if (lastRow < 2 || lastCol < 1) {
    SHEET_ROW_CACHE_[sheetKey] = [];
    return SHEET_ROW_CACHE_[sheetKey];
  }

  const values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();

  const rows = values.map(function (row, i) {
    const obj = {};
    headers.forEach(function (h, c) { obj[h] = normalizeSheetValueForRead_(sheetKey, h, row[c]); });
    if (sheetKey === 'SETTINGS' && PHONE_SETTING_KEYS_[String(obj['Key'] || '')]) {
      obj['Value'] = normalizePhoneDisplay_(obj['Value']);
    }
    obj._rowIndex = i + 2;
    return obj;
  });
  SHEET_ROW_CACHE_[sheetKey] = rows;
  crossRequestRowsPut_(sheetKey, rows);
  return rows;
}

function serializeCellValue_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]') {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm:ss");
  }
  return value;
}

function getSheetHeaders_(sheetKey) {
  if (SHEET_HEADER_CACHE_[sheetKey]) return SHEET_HEADER_CACHE_[sheetKey];

  const sheet = getSheet_(sheetKey);
  const configHeaders = CONFIG.HEADERS[sheetKey];
  let actual = readRawHeaders_(sheetKey).slice();

  const missing = configHeaders.filter(function (h) { return actual.indexOf(h) === -1; });
  if (missing.length) {
    const startCol = actual.length + 1;
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
    sheet.getRange(1, startCol, 1, missing.length).setFontWeight('bold').setBackground('#eaf1ff');
    actual = actual.concat(missing);
    delete SHEET_ROW_CACHE_[sheetKey];
    SHEET_RAWHEADER_CACHE_[sheetKey] = actual.slice();
  }
  ensurePhoneTextColumnFormats_(sheetKey, sheet, actual);
  SHEET_HEADER_CACHE_[sheetKey] = actual;
  return actual;
}

function appendRow_(sheetKey, rowObj) {
  const sheet = getSheet_(sheetKey);
  const headers = getSheetHeaders_(sheetKey);
  const row = headers.map(function (h) {
    return normalizeSheetValueForWrite_(sheetKey, h, rowObj[h]);
  });
  try {
    sheet.appendRow(row);
    return sheet.getLastRow();
  } finally {
    invalidateSheetCache_(sheetKey);
  }
}

function appendRows_(sheetKey, rowObjs) {
  if (!rowObjs || !rowObjs.length) return;
  const sheet = getSheet_(sheetKey);
  const headers = getSheetHeaders_(sheetKey);
  const rows = rowObjs.map(function (rowObj) {
    return headers.map(function (h) {
      return normalizeSheetValueForWrite_(sheetKey, h, rowObj[h]);
    });
  });
  try {
    sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, headers.length).setValues(rows);
  } finally {
    invalidateSheetCache_(sheetKey);
  }
}

function findRowIndex_(sheetKey, columnName, value) {
  const headers = getSheetHeaders_(sheetKey);
  if (headers.indexOf(columnName) === -1) throw new Error('Column not found: ' + columnName);

  const rows = getAllRows_(sheetKey);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][columnName]) === String(value)) return rows[i]._rowIndex;
  }
  return -1;
}

function findRow_(sheetKey, columnName, value) {
  const rows = getAllRows_(sheetKey);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][columnName]) === String(value)) {
      return { row: rows[i], rowIndex: rows[i]._rowIndex };
    }
  }
  return null;
}

function findRows_(sheetKey, columnName, value) {
  const rows = getAllRows_(sheetKey);
  const wanted = String(value);
  const result = [];
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][columnName]) === wanted) result.push(rows[i]);
  }
  return result;
}

function findFirstRow_(sheetKey, columnName, value) {
  const rows = getAllRows_(sheetKey);
  const wanted = String(value);
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][columnName]) === wanted) return rows[i];
  }
  return null;
}

function updateRowFields_(sheetKey, rowIndex, fields) {
  const sheet = getSheet_(sheetKey);
  const headers = getSheetHeaders_(sheetKey);

  const targets = [];
  Object.keys(fields).forEach(function (key) {
    const colIndex = headers.indexOf(key);
    if (colIndex !== -1) targets.push({ col: colIndex, value: normalizeSheetValueForWrite_(sheetKey, key, fields[key]), header: key });
  });
  if (!targets.length) return;

  if (targets.length === 1) {
    try {
      sheet.getRange(rowIndex, targets[0].col + 1).setValue(targets[0].value);
    } finally {
      invalidateSheetCache_(sheetKey);
    }
    return;
  }

  let minCol = targets[0].col, maxCol = targets[0].col;
  targets.forEach(function (t) {
    if (t.col < minCol) minCol = t.col;
    if (t.col > maxCol) maxCol = t.col;
  });

  const range = sheet.getRange(rowIndex, minCol + 1, 1, maxCol - minCol + 1);
  const row = range.getValues()[0];
  targets.forEach(function (t) { row[t.col - minCol] = t.value; });
  try {
    range.setValues([row]);
  } finally {
    invalidateSheetCache_(sheetKey);
  }
}

function deleteRow_(sheetKey, rowIndex) {
  const sheet = getSheet_(sheetKey);
  if (rowIndex < 2 || rowIndex > sheet.getLastRow()) throw new Error('Invalid row to delete.');
  try {
    sheet.deleteRow(rowIndex);
  } finally {
    invalidateSheetCache_(sheetKey);
  }
}

function getSettingsMap_() {
  const rows = getAllRows_('SETTINGS');
  const map = {};
  rows.forEach(function (r) { map[r['Key']] = r['Value']; });
  return map;
}

function setSetting_(key, value) {
  const isPhoneSetting = PHONE_SETTING_KEYS_[String(key || '')] === true;
  if (isPhoneSetting) value = normalizePhoneDisplay_(value);

  const rowIndex = findRowIndex_('SETTINGS', 'Key', key);
  if (rowIndex === -1) {
    if (isPhoneSetting) {
      const sheet = getSheet_('SETTINGS');
      const headers = getSheetHeaders_('SETTINGS');
      const valueCol = headers.indexOf('Value');
      if (valueCol !== -1) sheet.getRange(sheet.getLastRow() + 1, valueCol + 1).setNumberFormat('@');
    }
    appendRow_('SETTINGS', { 'Key': key, 'Value': value });
  } else {
    if (isPhoneSetting) {
      const sheet = getSheet_('SETTINGS');
      const headers = getSheetHeaders_('SETTINGS');
      const valueCol = headers.indexOf('Value');
      if (valueCol !== -1) sheet.getRange(rowIndex, valueCol + 1).setNumberFormat('@');
    }
    updateRowFields_('SETTINGS', rowIndex, { 'Value': value });
  }
}
