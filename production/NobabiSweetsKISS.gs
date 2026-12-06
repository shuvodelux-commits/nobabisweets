/**
 * NobabiSweetsKISS.gs
 * KISS Sweetshop & Doi Production + Factory-to-Shop Dispatch Module
 * Uses same Apps Script + Sheet setup as SherERP-v1.2-Mohim while keeping
 * full edit, update, and delete freedom with safe reversal.
 */

var NOBABI_SHEETS = Object.freeze({
  SWEET_MILK: 'Nobabi_Sweet_Milk',
  DOI_PROD: 'Nobabi_Doi_Production',
  DISPATCH: 'Nobabi_Shop_Dispatch'
});

var NOBABI_DOI_TYPES = Object.freeze([
  '2 kg Doi (২ কেজি দই)',
  '1 kg Doi (১ কেজি দই)',
  'Sara Doi (সারা দই)',
  'Bati Doi (বাটি দই)',
  'Tok Doi (টক দই)',
  'Shahi Doi (শাহী দই)'
]);

var NOBABI_HEADERS = Object.freeze({
  [NOBABI_SHEETS.SWEET_MILK]: [
    'id', 'date', 'mon_qty', 'milk_kg', 'milk_rate', 'milk_amount',
    'chhana_kg', 'sweet_name', 'made_kg', 'dispatched_kg',
    'factory_stock_kg', 'shop_stock_kg', 'notes', 'is_deleted', 'updated_at'
  ],
  [NOBABI_SHEETS.DOI_PROD]: [
    'id', 'date', 'shift', 'mon_qty', 'milk_kg', 'milk_rate', 'milk_amount',
    'doi_type', 'pots_made', 'dispatched_pcs', 'factory_stock_pcs',
    'shop_stock_pcs', 'karigor_name', 'notes', 'is_deleted', 'updated_at'
  ],
  [NOBABI_SHEETS.DISPATCH]: [
    'dispatch_id', 'date', 'side', 'item_name', 'qty', 'unit',
    'status', 'notes', 'is_deleted', 'updated_at'
  ]
});

function nobabiEnsureSheets_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(NOBABI_HEADERS).forEach(function (sheetName) {
    var sheet = ss.getSheetByName(sheetName);
    var expected = NOBABI_HEADERS[sheetName];
    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      sheet.setFrozenRows(1);
    } else if (sheet.getLastRow() === 0) {
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      sheet.setFrozenRows(1);
    }
  });
  return ss;
}

function nobabiReadRows_(sheetName) {
  nobabiEnsureSheets_();
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2) return [];
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var values = sheet.getRange(2, 1, lastRow - 1, lastCol).getValues();
  return values.map(function (row, idx) {
    var obj = { _rowNumber: idx + 2 };
    headers.forEach(function (h, cIdx) {
      if (h) obj[h] = row[cIdx];
    });
    return obj;
  }).filter(function (r) {
    return r.id || r.dispatch_id;
  });
}

function nobabiNum_(v) {
  var n = Number(v);
  return isNaN(n) ? 0 : n;
}

function nobabiUpsertRow_(sheetName, idField, payload) {
  nobabiEnsureSheets_();
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
  var headers = NOBABI_HEADERS[sheetName];
  var nowIso = new Date().toISOString();
  var idVal = payload[idField] || ('NBS-' + Date.now() + '-' + Math.floor(Math.random() * 1000));
  payload[idField] = idVal;
  payload.updated_at = nowIso;
  if (typeof payload.is_deleted === 'undefined') payload.is_deleted = false;

  var lastRow = sheet.getLastRow();
  var targetRow = -1;
  if (lastRow >= 2) {
    var idColIdx = headers.indexOf(idField) + 1;
    var ids = sheet.getRange(2, idColIdx, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0]) === String(idVal)) {
        targetRow = i + 2;
        break;
      }
    }
  }

  var rowValues = headers.map(function (h) {
    return typeof payload[h] !== 'undefined' ? payload[h] : '';
  });

  if (targetRow > 0) {
    sheet.getRange(targetRow, 1, 1, headers.length).setValues([rowValues]);
  } else {
    sheet.appendRow(rowValues);
  }
  return payload;
}

function nobabiSoftDelete_(sheetName, idField, idVal) {
  var rows = nobabiReadRows_(sheetName);
  var found = null;
  rows.forEach(function (r) {
    if (String(r[idField]) === String(idVal)) found = r;
  });
  if (!found) return { ok: false, error: 'Record not found: ' + idVal };
  found.is_deleted = true;
  found.updated_at = new Date().toISOString();
  nobabiUpsertRow_(sheetName, idField, found);
  return { ok: true, id: idVal, deleted: true };
}

function nobabiRecomputeBalances_() {
  var sweetRows = nobabiReadRows_(NOBABI_SHEETS.SWEET_MILK).filter(function (r) { return !r.is_deleted; });
  var doiRows = nobabiReadRows_(NOBABI_SHEETS.DOI_PROD).filter(function (r) { return !r.is_deleted; });
  var dispatchRows = nobabiReadRows_(NOBABI_SHEETS.DISPATCH).filter(function (r) { return !r.is_deleted; });

  var sweetDispatchedByItem = {};
  var doiDispatchedByType = {};
  dispatchRows.forEach(function (d) {
    var q = nobabiNum_(d.qty);
    var key = String(d.item_name || '').trim();
    if (String(d.side).toLowerCase() === 'sweets') {
      sweetDispatchedByItem[key] = (sweetDispatchedByItem[key] || 0) + q;
    } else if (String(d.side).toLowerCase() === 'doi') {
      doiDispatchedByType[key] = (doiDispatchedByType[key] || 0) + q;
    }
  });

  sweetRows.forEach(function (r) {
    var mon = nobabiNum_(r.mon_qty);
    var milkKg = nobabiNum_(r.milk_kg) > 0 ? nobabiNum_(r.milk_kg) : mon * 40;
    var rate = nobabiNum_(r.milk_rate);
    var amount = nobabiNum_(r.milk_amount) > 0 ? nobabiNum_(r.milk_amount) : milkKg * rate;
    var madeKg = nobabiNum_(r.made_kg);
    var itemKey = String(r.sweet_name || 'Misti (মিষ্টি)').trim();
    var dispKg = sweetDispatchedByItem[itemKey] || 0;
    var factoryStockKg = madeKg - dispKg;
    var shopStockKg = dispKg;

    nobabiUpsertRow_(NOBABI_SHEETS.SWEET_MILK, 'id', Object.assign({}, r, {
      mon_qty: mon,
      milk_kg: milkKg,
      milk_rate: rate,
      milk_amount: amount,
      chhana_kg: nobabiNum_(r.chhana_kg),
      made_kg: madeKg,
      dispatched_kg: dispKg,
      factory_stock_kg: factoryStockKg,
      shop_stock_kg: shopStockKg,
      is_deleted: false
    }));
  });

  doiRows.forEach(function (r) {
    var mon = nobabiNum_(r.mon_qty);
    var milkKg = nobabiNum_(r.milk_kg) > 0 ? nobabiNum_(r.milk_kg) : mon * 40;
    var rate = nobabiNum_(r.milk_rate);
    var amount = nobabiNum_(r.milk_amount) > 0 ? nobabiNum_(r.milk_amount) : milkKg * rate;
    var potsMade = nobabiNum_(r.pots_made);
    var doiKey = String(r.doi_type || '').trim();
    var dispPcs = doiDispatchedByType[doiKey] || 0;
    var factoryStockPcs = potsMade - dispPcs;
    var shopStockPcs = dispPcs;

    nobabiUpsertRow_(NOBABI_SHEETS.DOI_PROD, 'id', Object.assign({}, r, {
      mon_qty: mon,
      milk_kg: milkKg,
      milk_rate: rate,
      milk_amount: amount,
      pots_made: potsMade,
      dispatched_pcs: dispPcs,
      factory_stock_pcs: factoryStockPcs,
      shop_stock_pcs: shopStockPcs,
      is_deleted: false
    }));
  });
}

function saveNobabiSweetMilk(input) {
  var mon = nobabiNum_(input.mon_qty);
  var milkKg = nobabiNum_(input.milk_kg) > 0 ? nobabiNum_(input.milk_kg) : mon * 40;
  var rate = nobabiNum_(input.milk_rate);
  var amount = nobabiNum_(input.milk_amount) > 0 ? nobabiNum_(input.milk_amount) : milkKg * rate;

  var saved = nobabiUpsertRow_(NOBABI_SHEETS.SWEET_MILK, 'id', {
    id: input.id || '',
    date: input.date || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    mon_qty: mon || (milkKg / 40),
    milk_kg: milkKg,
    milk_rate: rate,
    milk_amount: amount,
    chhana_kg: nobabiNum_(input.chhana_kg),
    sweet_name: input.sweet_name || 'Misti / Sandesh (মিষ্টি / সন্দেশ)',
    made_kg: nobabiNum_(input.made_kg),
    notes: input.notes || '',
    is_deleted: false
  });
  nobabiRecomputeBalances_();
  return { ok: true, entry: saved };
}

function deleteNobabiSweetMilk(id) {
  var res = nobabiSoftDelete_(NOBABI_SHEETS.SWEET_MILK, 'id', id);
  nobabiRecomputeBalances_();
  return res;
}

function saveNobabiDoiProduction(input) {
  var mon = nobabiNum_(input.mon_qty);
  var milkKg = nobabiNum_(input.milk_kg) > 0 ? nobabiNum_(input.milk_kg) : mon * 40;
  var rate = nobabiNum_(input.milk_rate);
  var amount = nobabiNum_(input.milk_amount) > 0 ? nobabiNum_(input.milk_amount) : milkKg * rate;

  var saved = nobabiUpsertRow_(NOBABI_SHEETS.DOI_PROD, 'id', {
    id: input.id || '',
    date: input.date || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    shift: input.shift || 'Evening (সন্ধ্যা)',
    mon_qty: mon || (milkKg / 40),
    milk_kg: milkKg,
    milk_rate: rate,
    milk_amount: amount,
    doi_type: input.doi_type || NOBABI_DOI_TYPES[0],
    pots_made: nobabiNum_(input.pots_made),
    karigor_name: input.karigor_name || '',
    notes: input.notes || '',
    is_deleted: false
  });
  nobabiRecomputeBalances_();
  return { ok: true, entry: saved };
}

function deleteNobabiDoiProduction(id) {
  var res = nobabiSoftDelete_(NOBABI_SHEETS.DOI_PROD, 'id', id);
  nobabiRecomputeBalances_();
  return res;
}

function saveNobabiDispatch(input) {
  var side = String(input.side || 'Sweets');
  var defaultUnit = side.toLowerCase() === 'doi' ? 'pcs' : 'kg';
  var saved = nobabiUpsertRow_(NOBABI_SHEETS.DISPATCH, 'dispatch_id', {
    dispatch_id: input.dispatch_id || '',
    date: input.date || Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd'),
    side: side,
    item_name: input.item_name || '',
    qty: nobabiNum_(input.qty),
    unit: input.unit || defaultUnit,
    status: input.status || 'Dispatched / Ready for Sale',
    notes: input.notes || '',
    is_deleted: false
  });
  nobabiRecomputeBalances_();
  return { ok: true, dispatch: saved };
}

function deleteNobabiDispatch(dispatchId) {
  var res = nobabiSoftDelete_(NOBABI_SHEETS.DISPATCH, 'dispatch_id', dispatchId);
  nobabiRecomputeBalances_();
  return res;
}

function getNobabiSweetsDashboard() {
  nobabiEnsureSheets_();
  var sweetRows = nobabiReadRows_(NOBABI_SHEETS.SWEET_MILK).filter(function (r) { return !r.is_deleted; });
  var doiRows = nobabiReadRows_(NOBABI_SHEETS.DOI_PROD).filter(function (r) { return !r.is_deleted; });
  var dispatchRows = nobabiReadRows_(NOBABI_SHEETS.DISPATCH).filter(function (r) { return !r.is_deleted; });

  var sweetMilkKg = 0, sweetMilkAmt = 0, chhanaKg = 0, sweetMadeKg = 0, sweetDispKg = 0;
  sweetRows.forEach(function (r) {
    sweetMilkKg += nobabiNum_(r.milk_kg);
    sweetMilkAmt += nobabiNum_(r.milk_amount);
    chhanaKg += nobabiNum_(r.chhana_kg);
    sweetMadeKg += nobabiNum_(r.made_kg);
    sweetDispKg += nobabiNum_(r.dispatched_kg);
  });

  var doiMilkKg = 0, doiMilkAmt = 0, doiPotsMade = 0, doiDispPcs = 0;
  var doiByType = {};
  NOBABI_DOI_TYPES.forEach(function (t) { doiByType[t] = 0; });
  doiRows.forEach(function (r) {
    doiMilkKg += nobabiNum_(r.milk_kg);
    doiMilkAmt += nobabiNum_(r.milk_amount);
    var pots = nobabiNum_(r.pots_made);
    doiPotsMade += pots;
    doiDispPcs += nobabiNum_(r.dispatched_pcs);
    var dt = String(r.doi_type || '');
    doiByType[dt] = (doiByType[dt] || 0) + pots;
  });

  return {
    theme: { primary: '#d91c5c', accent: '#ff4d6d', softBg: '#fff1f4' },
    doiTypes: NOBABI_DOI_TYPES,
    summary: {
      sweetMilkKg: sweetMilkKg,
      sweetMilkMon: sweetMilkKg / 40,
      sweetMilkAmt: sweetMilkAmt,
      chhanaKg: chhanaKg,
      sweetMadeKg: sweetMadeKg,
      sweetDispKg: sweetDispKg,
      sweetFactoryStockKg: sweetMadeKg - sweetDispKg,
      sweetShopStockKg: sweetDispKg,
      doiMilkKg: doiMilkKg,
      doiMilkMon: doiMilkKg / 40,
      doiMilkAmt: doiMilkAmt,
      doiPotsMade: doiPotsMade,
      doiDispPcs: doiDispPcs,
      doiFactoryStockPcs: doiPotsMade - doiDispPcs,
      doiShopStockPcs: doiDispPcs,
      doiByType: doiByType
    },
    sweetLogs: sweetRows,
    doiLogs: doiRows,
    dispatches: dispatchRows
  };
}
