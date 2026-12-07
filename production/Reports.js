/**
 * Reports.js
 * ---------------------------------------------------------------------
 * Read-only reporting layer. Every figure is derived live from the sheets
 * another module already owns.
 *
 * Extended for Nobabi Sweets ERP:
 *   - getBalanceSheetReport() includes Factory Inventory (Unconsumed Milk
 *     + Factory Sweets Stock + Factory Doi Stock) and Gwala Dadon Advances
 *     as live Current Assets so Assets === Liabilities + Equity holds to
 *     0.00 across all factory purchases, batches, dispatches, damages,
 *     reworks, and Gwala Dadon advances/settlements.
 *   - getSweetFactoryReport() provides a printable date-range operational
 *     & damage/rework report.
 * ---------------------------------------------------------------------
 */

const REPORT_TYPES = [
  { key: 'sales',        label: 'Sales' },
  { key: 'purchase',     label: 'Purchase' },
  { key: 'stock',        label: 'Stock & Valuation' },
  { key: 'cashbank',     label: 'Cash & Bank' },
  { key: 'profit',       label: 'Profit' },
  { key: 'sweetfactory', label: 'Sweet Factory & Damage' },
  { key: 'balancesheet', label: 'Balance Sheet' }
];

// ---------------------------------------------------------------- helpers

function reportRange_(filters) {
  filters = filters || {};
  const today = formatDate_(new Date());
  let from = sanitizeInput_(filters.from);
  let to = sanitizeInput_(filters.to);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) from = today.slice(0, 8) + '01';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to)) to = today;
  if (from > to) { const swap = from; from = to; to = swap; }
  return { from: from, to: to };
}

function inRange_(dateStr, range) {
  if (!dateStr) return false;
  return dateStr >= range.from && dateStr <= range.to;
}

function tsDateOnly_(value) {
  return String(value || '').slice(0, 10);
}

function sortedByDesc_(map, field) {
  return Object.keys(map)
    .map(function (k) { return map[k]; })
    .sort(function (a, b) { return (Number(b[field]) || 0) - (Number(a[field]) || 0); });
}

function getInventoryValueAtCost_() {
  const cacheKey = 'db:v2:derived:inventory-value';
  try {
    const cached = CacheService.getScriptCache().get(cacheKey);
    if (cached !== null && cached !== '') return Number(cached) || 0;
  } catch (e) {}
  const activeProductIds = {};
  activeRows_('PRODUCTS').forEach(function (p) {
    if (bundleProductType_(p) === 'Bundle') return;
    activeProductIds[p['Product ID']] = true;
  });
  const value = roundMoney_(getAllRows_('STOCK_LOTS').reduce(function (sum, l) {
    if (String(l['Status'] || '').toLowerCase() === 'deleted') return sum;
    if (!activeProductIds[l['Product ID']]) return sum;
    return sum + (Number(l['Remaining Quantity']) || 0) * (Number(l['Purchase Price']) || 0);
  }, 0));
  try { CacheService.getScriptCache().put(cacheKey, String(value), 30); } catch (e) {}
  return value;
}

function getReportsBootstrap(token) {
  try {
    requirePermission_(token, 'reports', 'view');
    const settings = getSettingsMap_();
    const today = formatDate_(new Date());
    return ok_({
      reportTypes: REPORT_TYPES,
      currencySymbol: settings['Currency Symbol'] || '',
      shopName: settings['Shop Name'] || CONFIG.APP_NAME,
      defaultFrom: today.slice(0, 8) + '01',
      defaultTo: today
    });
  } catch (err) {
    logError_('getReportsBootstrap', err);
    return fail_(err.message);
  }
}

// ----------------------------------------------------------- Sales report

function getSalesReport(token, filters) {
  try {
    requirePermission_(token, 'reports', 'view');
    const range = reportRange_(filters);

    const allSales = getAllRows_('SALES');
    const sales = allSales.filter(function (s) {
      return !isDeleted_(s) && inRange_(safeDateOnly_(s['Date']), range);
    });
    assertUniqueSalesInvoiceIds_(sales, 'Sales report', allSales);
    const invoiceIds = {};
    const saleByInvoice = {};
    sales.forEach(function (s) {
      invoiceIds[s['Invoice ID']] = true;
      saleByInvoice[s['Invoice ID']] = s;
    });

    const returnedByInvoice = {};
    activeSalesReturnItems_().forEach(function (ri) {
      if (!invoiceIds[ri['Invoice ID']]) return;
      const parent = saleByInvoice[ri['Invoice ID']];
      returnedByInvoice[ri['Invoice ID']] =
        roundMoney_((returnedByInvoice[ri['Invoice ID']] || 0) + economicReturnLineAmount_(ri, parent['Subtotal'], parent['Grand Total']));
    });

    const salesNeedSettlement = sales.some(function (s) {
      return String(s['Customer ID'] || '') && (Number(s['Due Amount']) || 0) > 0.004;
    });
    const customerLedgerById = {};
    const salesSettlementReturns = salesNeedSettlement ? activeRows_('SALES_RETURN') : [];
    if (salesNeedSettlement) {
      getAllRows_('CUSTOMER_LEDGER').forEach(function (row) {
        const customerId = String(row['Customer ID'] || '');
        if (!customerLedgerById[customerId]) customerLedgerById[customerId] = [];
        customerLedgerById[customerId].push(row);
      });
    }
    const customerStateById = {};

    const byDay = {}, byPaymentType = {}, byCustomer = {};
    let grossSales = 0, discount = 0, returned = 0, paid = 0, due = 0;

    sales.forEach(function (s) {
      const day = safeDateOnly_(s['Date']);
      const gross = Number(s['Grand Total']) || 0;
      const ret = returnedByInvoice[s['Invoice ID']] || 0;
      const net = gross - ret;

      grossSales = roundMoney_(grossSales + gross);
      discount = roundMoney_(discount + (Number(s['Discount']) || 0));
      returned = roundMoney_(returned + ret);
      let paidAmount = Number(s['Paid Amount']) || 0;
      let dueAmount = Number(s['Due Amount']) || 0;
      const customerId = String(s['Customer ID'] || '');
      if (customerId && dueAmount > 0.004 &&
          typeof customerSettlementState_ === 'function' &&
          typeof customerInvoiceSettlementSnapshotFromState_ === 'function') {
        if (!customerStateById[customerId]) {
          customerStateById[customerId] = customerSettlementState_(customerId, {
            ledgerRows: customerLedgerById[customerId] || [],
            returnRows: salesSettlementReturns
          });
        }
        const settlementState = customerStateById[customerId];
        const settlement = customerInvoiceSettlementSnapshotFromState_(s, settlementState);
        if (settlement) {
          paidAmount = roundMoney_(
            (Number(s['Paid Amount']) || 0) +
            (Number((settlementState.paymentByInvoice || {})[s['Invoice ID']]) || 0)
          );
          dueAmount = Number(settlement.dueAmount) || 0;
        }
      }
      paid = roundMoney_(paid + paidAmount);
      due = roundMoney_(due + dueAmount);

      if (!byDay[day]) byDay[day] = { label: day, invoices: 0, gross: 0, returned: 0, net: 0 };
      byDay[day].invoices++; byDay[day].gross = roundMoney_(byDay[day].gross + gross);
      byDay[day].returned = roundMoney_(byDay[day].returned + ret); byDay[day].net = roundMoney_(byDay[day].net + net);

      const pt = s['Payment Type'] || 'Unknown';
      if (!byPaymentType[pt]) byPaymentType[pt] = { label: pt, invoices: 0, gross: 0, net: 0 };
      byPaymentType[pt].invoices++; byPaymentType[pt].gross = roundMoney_(byPaymentType[pt].gross + gross); byPaymentType[pt].net = roundMoney_(byPaymentType[pt].net + net);

      const cname = s['Customer Name'] || 'Walk-in Customer';
      if (!byCustomer[cname]) byCustomer[cname] = { label: cname, invoices: 0, gross: 0, net: 0 };
      byCustomer[cname].invoices++; byCustomer[cname].gross = roundMoney_(byCustomer[cname].gross + gross); byCustomer[cname].net = roundMoney_(byCustomer[cname].net + net);
    });

    return ok_({
      range: range,
      totals: {
        invoices: sales.length,
        grossSales: grossSales,
        discount: discount,
        returned: returned,
        netSales: roundMoney_(grossSales - returned),
        paid: paid,
        due: due
      },
      byDay: Object.keys(byDay).sort().map(function (k) { return byDay[k]; }),
      byPaymentType: sortedByDesc_(byPaymentType, 'net'),
      topCustomers: sortedByDesc_(byCustomer, 'net').slice(0, 15)
    });
  } catch (err) {
    logError_('getSalesReport', err);
    return fail_(err.message);
  }
}

// -------------------------------------------------------- Purchase report

function getPurchaseReport(token, filters) {
  try {
    requirePermission_(token, 'reports', 'view');
    const range = reportRange_(filters);

    const purchases = activeRows_('PURCHASES').filter(function (p) {
      return inRange_(safeDateOnly_(p['Date']), range);
    });
    const purchaseIds = {};
    const purchaseById = {};
    purchases.forEach(function (p) {
      purchaseIds[p['Purchase ID']] = true;
      purchaseById[p['Purchase ID']] = p;
    });

    const returnedByPurchase = {};
    activePurchaseReturnItems_().forEach(function (ri) {
      if (!purchaseIds[ri['Purchase ID']]) return;
      const parent = purchaseById[ri['Purchase ID']];
      returnedByPurchase[ri['Purchase ID']] =
        roundMoney_((returnedByPurchase[ri['Purchase ID']] || 0) + economicReturnLineAmount_(ri, parent['Subtotal'], parent['Grand Total']));
    });

    const purchasesNeedSettlement = purchases.some(function (p) {
      return String(p['Supplier ID'] || '') && (Number(p['Due Amount']) || 0) > 0.004;
    });
    const supplierLedgerById = {};
    const purchaseSettlementReturns = purchasesNeedSettlement ? activeRows_('PURCHASE_RETURN') : [];
    if (purchasesNeedSettlement) {
      getAllRows_('SUPPLIER_LEDGER').forEach(function (row) {
        const supplierId = String(row['Supplier ID'] || '');
        if (!supplierLedgerById[supplierId]) supplierLedgerById[supplierId] = [];
        supplierLedgerById[supplierId].push(row);
      });
    }
    const supplierStateById = {};

    const byDay = {}, bySupplier = {};
    let grossPurchases = 0, discount = 0, returned = 0, paid = 0, due = 0;

    purchases.forEach(function (p) {
      const day = safeDateOnly_(p['Date']);
      const gross = Number(p['Grand Total']) || 0;
      const ret = returnedByPurchase[p['Purchase ID']] || 0;
      const net = gross - ret;

      grossPurchases = roundMoney_(grossPurchases + gross);
      discount = roundMoney_(discount + (Number(p['Discount']) || 0));
      returned = roundMoney_(returned + ret);
      let paidAmount = Number(p['Paid Amount']) || 0;
      let dueAmount = Number(p['Due Amount']) || 0;
      const supplierId = String(p['Supplier ID'] || '');
      if (supplierId && dueAmount > 0.004 &&
          typeof supplierSettlementState_ === 'function' &&
          typeof supplierPurchaseSettlementSnapshotFromState_ === 'function') {
        if (!supplierStateById[supplierId]) {
          supplierStateById[supplierId] = supplierSettlementState_(supplierId, {
            ledgerRows: supplierLedgerById[supplierId] || [],
            returnRows: purchaseSettlementReturns
          });
        }
        const settlementState = supplierStateById[supplierId];
        const settlement = supplierPurchaseSettlementSnapshotFromState_(p, settlementState);
        if (settlement) {
          paidAmount = roundMoney_(
            (Number(p['Paid Amount']) || 0) +
            (Number((settlementState.paymentByPurchase || {})[p['Purchase ID']]) || 0)
          );
          dueAmount = Number(settlement.dueAmount) || 0;
        }
      }
      paid = roundMoney_(paid + paidAmount);
      due = roundMoney_(due + dueAmount);

      if (!byDay[day]) byDay[day] = { label: day, purchases: 0, gross: 0, returned: 0, net: 0 };
      byDay[day].purchases++; byDay[day].gross = roundMoney_(byDay[day].gross + gross);
      byDay[day].returned = roundMoney_(byDay[day].returned + ret); byDay[day].net = roundMoney_(byDay[day].net + net);

      const sname = p['Supplier Name'] || 'Unknown';
      if (!bySupplier[sname]) bySupplier[sname] = { label: sname, purchases: 0, gross: 0, net: 0, due: 0 };
      bySupplier[sname].purchases++; bySupplier[sname].gross = roundMoney_(bySupplier[sname].gross + gross);
      bySupplier[sname].net = roundMoney_(bySupplier[sname].net + net); bySupplier[sname].due = roundMoney_(bySupplier[sname].due + dueAmount);
    });

    return ok_({
      range: range,
      totals: {
        purchases: purchases.length,
        grossPurchases: grossPurchases,
        discount: discount,
        returned: returned,
        netPurchases: roundMoney_(grossPurchases - returned),
        paid: paid,
        due: due
      },
      byDay: Object.keys(byDay).sort().map(function (k) { return byDay[k]; }),
      topSuppliers: sortedByDesc_(bySupplier, 'net').slice(0, 15)
    });
  } catch (err) {
    logError_('getPurchaseReport', err);
    return fail_(err.message);
  }
}

// ------------------------------------------------- Stock & valuation report

function getStockReport(token) {
  try {
    requirePermission_(token, 'reports', 'view');

    const products = activeRows_('PRODUCTS');
    const lotValueByProduct = {}, lotQtyByProduct = {}, lotsByProduct = {};
    getAllRows_('STOCK_LOTS').forEach(function (l) {
      if (String(l['Status'] || '').toLowerCase() === 'deleted') return;
      const pid = l['Product ID'];
      (lotsByProduct[pid] = lotsByProduct[pid] || []).push(l);
      const qty = Number(l['Remaining Quantity']) || 0;
      if (qty === 0) return;
      lotValueByProduct[pid] = (lotValueByProduct[pid] || 0) + qty * (Number(l['Purchase Price']) || 0);
      lotQtyByProduct[pid] = (lotQtyByProduct[pid] || 0) + qty;
    });

    let totalValue = 0, totalRetailValue = 0, lowStockCount = 0, outOfStockCount = 0, activeCount = 0;
    const rows = products.map(function (p) {
      const pid = p['Product ID'];
      const isBundle = bundleProductType_(p) === 'Bundle';
      const stock = isBundle ? 0 : (Number(p['Current Stock']) || 0);
      const minStock = Number(p['Minimum Stock']) || 0;
      const lotValue = isBundle ? 0 : roundMoney_(lotValueByProduct[pid] || 0);
      const lotQty = isBundle ? 0 : (lotQtyByProduct[pid] || 0);
      const retail = isBundle ? 0 : roundMoney_(stock * (Number(p['Selling Price']) || 0));
      const isActive = p['Status'] !== 'Inactive';

      if (isActive) {
        activeCount++;
        totalValue = roundMoney_(totalValue + lotValue);
        totalRetailValue = roundMoney_(totalRetailValue + retail);
        if (!isBundle) {
          if (stock <= 0) outOfStockCount++;
          else if (stock <= minStock) lowStockCount++;
        }
      }

      return {
        productId: pid,
        name: p['Product Name'],
        category: p['Category'] || 'Uncategorized',
        unit: p['Unit'] || '',
        stock: stock,
        minStock: minStock,
        purchasePrice: nextLotCost_(pid, lotsByProduct[pid] || [], p),
        sellingPrice: Number(p['Selling Price']) || 0,
        lotQuantity: lotQty,
        lotValue: lotValue,
        retailValue: retail,
        status: p['Status'] || 'Active',
        lotMismatch: !isBundle && isActive && Math.abs(lotQty - stock) > 1e-8
      };
    }).sort(function (a, b) { return b.lotValue - a.lotValue; });

    const byCategory = {};
    rows.forEach(function (r) {
      if (r.status === 'Inactive') return;
      if (!byCategory[r.category]) byCategory[r.category] = { label: r.category, products: 0, stock: 0, value: 0 };
      byCategory[r.category].products++;
      byCategory[r.category].stock += r.stock;
      byCategory[r.category].value = roundMoney_(byCategory[r.category].value + r.lotValue);
    });

    return ok_({
      totals: {
        products: products.length,
        activeProducts: activeCount,
        inventoryValue: totalValue,
        retailValue: totalRetailValue,
        potentialMargin: roundMoney_(totalRetailValue - totalValue),
        lowStockCount: lowStockCount,
        outOfStockCount: outOfStockCount,
        mismatchCount: rows.filter(function (r) { return r.lotMismatch; }).length
      },
      byCategory: sortedByDesc_(byCategory, 'value'),
      products: rows,
      lowStock: rows.filter(function (r) {
        return r.status !== 'Inactive' && r.stock <= r.minStock;
      })
    });
  } catch (err) {
    logError_('getStockReport', err);
    return fail_(err.message);
  }
}

// ------------------------------------------------------ Cash & Bank report

function getCashBankReport(token, filters) {
  try {
    requirePermission_(token, 'reports', 'view');
    const range = reportRange_(filters);

    let cashOpening = 0;
    const cashInRange = [];
    activeRows_('CASH_BOOK')
      .slice()
      .sort(function (a, b) {
        const ad = tsDateOnly_(a['Date']), bd = tsDateOnly_(b['Date']);
        if (ad !== bd) return ad < bd ? -1 : 1;
        return String(a['Entry ID'] || '').localeCompare(String(b['Entry ID'] || ''));
      })
      .forEach(function (r) {
        const d = tsDateOnly_(r['Date']);
        const delta = (Number(r['Credit']) || 0) - (Number(r['Debit']) || 0);
        if (d < range.from) cashOpening = roundMoney_(cashOpening + delta);
        else if (d <= range.to) cashInRange.push(r);
      });

    const cashByType = {};
    let cashIn = 0, cashOut = 0;
    cashInRange.forEach(function (r) {
      const t = r['Type'] || 'Other';
      const credit = Number(r['Credit']) || 0;
      const debit = Number(r['Debit']) || 0;
      cashIn = roundMoney_(cashIn + credit); cashOut = roundMoney_(cashOut + debit);
      if (!cashByType[t]) cashByType[t] = { label: t, entries: 0, inflow: 0, outflow: 0, net: 0 };
      cashByType[t].entries++; cashByType[t].inflow = roundMoney_(cashByType[t].inflow + credit);
      cashByType[t].outflow = roundMoney_(cashByType[t].outflow + debit);
      cashByType[t].net = roundMoney_(cashByType[t].net + credit - debit);
    });
    const cashClosing = roundMoney_(cashOpening + cashIn - cashOut);

    const allBankRows = getAllRows_('BANK_BOOK');
    const bankReversalTargets = {};
    allBankRows.forEach(function (r) {
      if (r['Reversal Of']) bankReversalTargets[String(r['Reversal Of'])] = true;
    });
    const bankRows = allBankRows.filter(function (r) {
      return r['Status'] !== 'Reversed' || bankReversalTargets[String(r['Entry ID'] || '')];
    });
    const banks = getAllRows_('BANK_ACCOUNTS')
      .filter(function (b) { return b['Status'] !== 'Inactive'; })
      .map(function (acct) {
        const id = acct['Bank Account ID'];
        const accountRows = bankRows.filter(function (r) { return r['Bank Account ID'] === id; })
          .sort(function (a, b) {
            const ad = tsDateOnly_(a['Date']), bd = tsDateOnly_(b['Date']);
            if (ad !== bd) return ad < bd ? -1 : 1;
            return String(a['Entry ID'] || '').localeCompare(String(b['Entry ID'] || ''));
          });
        const hasOpeningRow = accountRows.some(function (r) { return r['Type'] === 'Opening Balance'; });
        let opening = hasOpeningRow ? 0 : roundMoney_(Number(acct['Opening Balance']) || 0);
        const rowsInRange = [];
        accountRows.forEach(function (r) {
          const d = tsDateOnly_(r['Date']);
          const delta = (Number(r['Credit']) || 0) - (Number(r['Debit']) || 0);
          if (d < range.from) opening = roundMoney_(opening + delta);
          else if (d <= range.to) rowsInRange.push(r);
        });
        let inflow = 0, outflow = 0;
        rowsInRange.forEach(function (r) {
          inflow = roundMoney_(inflow + (Number(r['Credit']) || 0));
          outflow = roundMoney_(outflow + (Number(r['Debit']) || 0));
        });
        return {
          id: id,
          name: acct['Account Name'],
          bankName: acct['Bank Name'] || '',
          opening: opening,
          inflow: inflow,
          outflow: outflow,
          closing: roundMoney_(opening + inflow - outflow),
          entries: rowsInRange.length,
          currentBalance: roundMoney_(Number(acct['Current Balance']) || 0)
        };
      });

    const bankTotals = banks.reduce(function (acc, b) {
      acc.opening = roundMoney_(acc.opening + b.opening); acc.inflow = roundMoney_(acc.inflow + b.inflow);
      acc.outflow = roundMoney_(acc.outflow + b.outflow); acc.closing = roundMoney_(acc.closing + b.closing);
      return acc;
    }, { opening: 0, inflow: 0, outflow: 0, closing: 0 });

    return ok_({
      range: range,
      cash: {
        opening: cashOpening,
        inflow: cashIn,
        outflow: cashOut,
        closing: cashClosing,
        entries: cashInRange.length,
        byType: sortedByDesc_(cashByType, 'inflow')
      },
      banks: banks,
      bankTotals: bankTotals,
      combined: {
        opening: roundMoney_(cashOpening + bankTotals.opening),
        closing: roundMoney_(cashClosing + bankTotals.closing)
      }
    });
  } catch (err) {
    logError_('getCashBankReport', err);
    return fail_(err.message);
  }
}

// ---------------------------------------------------------- Profit report

function computePurchaseDiscountIncome_(range) {
  const purchasesInRange = activeRows_('PURCHASES').filter(function (p) {
    return inRange_(safeDateOnly_(p['Date']), range) &&
      ((Number(p['Discount']) || 0) > 0 || (Number(p['Landed Cost']) || 0) > 0);
  });
  if (!purchasesInRange.length) {
    return {
      grossPurchaseDiscount: 0,
      returnedPurchaseDiscount: 0,
      netPurchaseDiscount: 0,
      returnedPurchaseLandedCost: 0
    };
  }

  const purchaseById = {};
  let grossPurchaseDiscount = 0;
  purchasesInRange.forEach(function (p) {
    const id = p['Purchase ID'];
    purchaseById[id] = p;
    grossPurchaseDiscount = roundMoney_(grossPurchaseDiscount + (Number(p['Discount']) || 0));
  });

  const boughtByPurchaseProduct = {};
  getAllRows_('PURCHASE_ITEMS').forEach(function (pi) {
    const pid = pi['Purchase ID'];
    if (!purchaseById[pid]) return;
    const key = pid + '|' + pi['Product ID'];
    if (!boughtByPurchaseProduct[key]) boughtByPurchaseProduct[key] = { qty: 0, grossValue: 0, landedShare: 0 };
    const qty = Number(pi['Quantity']) || 0;
    boughtByPurchaseProduct[key].qty += qty;
    boughtByPurchaseProduct[key].grossValue += qty * (Number(pi['Unit Price']) || 0);
    boughtByPurchaseProduct[key].landedShare = roundMoney_(
      boughtByPurchaseProduct[key].landedShare + (Number(pi['Landed Cost']) || 0)
    );
  });

  const returnedDiscByPurchase = {};
  const returnedLandedByPurchase = {};
  activePurchaseReturnItems_().forEach(function (ri) {
    const pid = ri['Purchase ID'];
    const parent = purchaseById[pid];
    if (!parent) return;
    const retQty = Number(ri['Return Quantity']) || 0;
    if (retQty <= 0) return;
    const sub = Number(parent['Subtotal']) || 0;
    const disc = Number(parent['Discount']) || 0;
    const goodsNet = roundMoney_(Math.max(0, sub - disc));
    const economic = economicReturnLineAmount_(ri, sub, goodsNet);
    const bought = boughtByPurchaseProduct[pid + '|' + ri['Product ID']];
    let returnedGross = 0;
    if (bought && bought.qty > 0) {
      returnedGross = roundMoney_(retQty * (bought.grossValue / bought.qty));
      if (bought.landedShare > 0) {
        const lineLanded = roundMoney_(retQty * (bought.landedShare / bought.qty));
        returnedLandedByPurchase[pid] = roundMoney_((returnedLandedByPurchase[pid] || 0) + lineLanded);
      }
    } else {
      returnedGross = goodsNet > 0 && sub > 0 ? roundMoney_(economic * (sub / goodsNet)) : economic;
    }
    const lineReturnedDisc = Math.max(0, roundMoney_(returnedGross - economic));
    returnedDiscByPurchase[pid] = roundMoney_((returnedDiscByPurchase[pid] || 0) + lineReturnedDisc);
  });

  let returnedPurchaseDiscount = 0;
  let returnedPurchaseLandedCost = 0;
  Object.keys(purchaseById).forEach(function (pid) {
    const maxDisc = roundMoney_(Number(purchaseById[pid]['Discount']) || 0);
    const clawedBack = Math.min(maxDisc, roundMoney_(returnedDiscByPurchase[pid] || 0));
    returnedPurchaseDiscount = roundMoney_(returnedPurchaseDiscount + clawedBack);
    const maxLanded = roundMoney_(Number(purchaseById[pid]['Landed Cost']) || 0);
    const landedLoss = Math.min(maxLanded, roundMoney_(returnedLandedByPurchase[pid] || 0));
    returnedPurchaseLandedCost = roundMoney_(returnedPurchaseLandedCost + landedLoss);
  });

  const netPurchaseDiscount = roundMoney_(Math.max(0, grossPurchaseDiscount - returnedPurchaseDiscount));
  return {
    grossPurchaseDiscount: grossPurchaseDiscount,
    returnedPurchaseDiscount: returnedPurchaseDiscount,
    netPurchaseDiscount: netPurchaseDiscount,
    returnedPurchaseLandedCost: returnedPurchaseLandedCost
  };
}

function computeProfit_(range) {
  range = range || { from: '', to: '' };
  const allSales = getAllRows_('SALES');
  const sales = allSales.filter(function (s) {
    return !isDeleted_(s) && inRange_(safeDateOnly_(s['Date']), range);
  });
  assertUniqueSalesInvoiceIds_(sales, 'Profit report', allSales);
  const generation = (function () {
    try { return CacheService.getScriptCache().get('db:v2:derived:generation:profit') || '0'; }
    catch (e) { return '0'; }
  })();
  const cacheKey = 'db:v2:derived:profit:' + generation + ':' + String(range.from) + ':' + String(range.to);
  try {
    const cached = CacheService.getScriptCache().get(cacheKey);
    if (cached) return JSON.parse(cached);
  } catch (e) {}

  const factorByInvoice = {}, saleByInvoice = {}, inScope = {};
  let grossSales = 0, discountTotal = 0;
  sales.forEach(function (s) {
    const id = s['Invoice ID'];
    const subtotal = Number(s['Subtotal']) || 0;
    const grand = Number(s['Grand Total']) || 0;
    factorByInvoice[id] = subtotal > 0 ? grand / subtotal : 1;
    saleByInvoice[id] = s;
    inScope[id] = true;
    grossSales += grand;
    discountTotal += Number(s['Discount']) || 0;
  });

  const byProduct = {};
  const netQtyByInvoiceProduct = {};
  const costQtyByInvoiceProduct = {};
  function addInvoiceProductQty_(map, invoiceId, productId, qty) {
    if (!map[invoiceId]) map[invoiceId] = {};
    map[invoiceId][productId] = (map[invoiceId][productId] || 0) + (Number(qty) || 0);
  }
  function bucket_(pid, name) {
    if (!byProduct[pid]) {
      byProduct[pid] = {
        productId: pid, label: name || pid,
        qtySold: 0, qtyReturned: 0, revenue: 0, cost: 0, profit: 0
      };
    }
    if (name && byProduct[pid].label === pid) byProduct[pid].label = name;
    return byProduct[pid];
  }

  getAllRows_('SALE_ITEMS').forEach(function (i) {
    const id = i['Invoice ID'];
    if (!inScope[id]) return;
    const b = bucket_(i['Product ID'], i['Product Name']);
    const soldQty = Number(i['Quantity']) || 0;
    b.qtySold += soldQty;
    addInvoiceProductQty_(netQtyByInvoiceProduct, id, i['Product ID'], soldQty);
    const rawLineTotal = i['Line Total'];
    const grossLineTotal = rawLineTotal !== '' && rawLineTotal !== null && rawLineTotal !== undefined && isValidNonNegativeNumber_(rawLineTotal)
      ? Number(rawLineTotal)
      : (Number(i['Quantity']) || 0) * (Number(i['Unit Price']) || 0);
    b.revenue += grossLineTotal * factorByInvoice[id];
  });

  let returnedTotal = 0, vendorAbsorbedCogs = 0;
  activeSalesReturnItems_().forEach(function (ri) {
    const id = ri['Invoice ID'];
    if (!inScope[id]) return;
    const b = bucket_(ri['Product ID'], ri['Product Name']);
    const parent = saleByInvoice[id];
    const scaled = economicReturnLineAmount_(ri, parent['Subtotal'], parent['Grand Total']);
    b.qtyReturned += Number(ri['Return Quantity']) || 0;
    addInvoiceProductQty_(netQtyByInvoiceProduct, id, ri['Product ID'], -(Number(ri['Return Quantity']) || 0));
    b.revenue -= scaled;
    returnedTotal += scaled;
    const vAbsCost = Number(ri['Vendor Absorbed Cost']) || 0;
    const vAbsQty = Number(ri['Vendor Absorbed Qty']) || 0;
    if (vAbsCost > 0) {
      vendorAbsorbedCogs += vAbsCost;
      b.cost -= vAbsCost;
    }
    if (vAbsQty > 0) {
      addInvoiceProductQty_(costQtyByInvoiceProduct, id, ri['Product ID'], -vAbsQty);
    }
  });

  let cogs = 0;
  getAllRows_('SALE_ITEM_LOTS').forEach(function (l) {
    const id = l['Invoice ID'];
    if (!inScope[id]) return;
    const lineCost = (Number(l['Quantity']) || 0) * (Number(l['Unit Cost']) || 0);
    cogs += lineCost;
    bucket_(l['Source Sale Product ID'] || l['Product ID'], '').cost += lineCost;
    addInvoiceProductQty_(costQtyByInvoiceProduct, id, l['Product ID'], Number(l['Quantity']) || 0);
  });

  activeRows_('VENDOR_SOURCING').forEach(function (v) {
    const id = v['Invoice ID'];
    if (!inScope[id]) return;
    const qty = Number(v['Quantity']) || 0;
    const rawTotal = v['Total Cost'];
    const lineCost = rawTotal !== '' && rawTotal !== null && rawTotal !== undefined && isValidNonNegativeNumber_(rawTotal)
      ? Number(rawTotal)
      : qty * (Number(v['Unit Cost']) || 0);
    cogs += lineCost;
    bucket_(v['Product ID'], v['Product Name']).cost += lineCost;
    addInvoiceProductQty_(costQtyByInvoiceProduct, id, v['Product ID'], qty);
  });
  cogs -= vendorAbsorbedCogs;

  Object.keys(byProduct).forEach(function (pid) {
    byProduct[pid].revenue = roundMoney_(byProduct[pid].revenue);
    byProduct[pid].cost = roundMoney_(byProduct[pid].cost);
    byProduct[pid].profit = roundMoney_(byProduct[pid].revenue - byProduct[pid].cost);
  });

  const expenseByCategory = {};
  let expenses = 0;
  activeRows_('EXPENSES').forEach(function (e) {
    if (e['Status'] === 'Cancelled') return;
    if (!inRange_(safeDateOnly_(e['Date']), range)) return;
    const amt = Number(e['Amount']) || 0;
    expenses = roundMoney_(expenses + amt);
    const cat = e['Category Name'] || 'Uncategorized';
    if (!expenseByCategory[cat]) expenseByCategory[cat] = { label: cat, entries: 0, amount: 0 };
    expenseByCategory[cat].entries++;
    expenseByCategory[cat].amount = roundMoney_(expenseByCategory[cat].amount + amt);
  });

  grossSales = roundMoney_(grossSales);
  discountTotal = roundMoney_(discountTotal);
  returnedTotal = roundMoney_(returnedTotal);
  cogs = roundMoney_(cogs);
  const netRevenue = roundMoney_(grossSales - returnedTotal);
  const grossProfit = roundMoney_(netRevenue - cogs);
  const settlementDiscount = computeSettlementDiscountProfit_(range);
  const purchaseDiscount = computePurchaseDiscountIncome_(range);
  const netProfit = roundMoney_(
    grossProfit - expenses + settlementDiscount.netProfitImpact +
    purchaseDiscount.netPurchaseDiscount - (purchaseDiscount.returnedPurchaseLandedCost || 0)
  );

  const saleBundleSnapshots = getAllRows_('SALE_BUNDLE_COMPONENTS');
  saleBundleSnapshots.forEach(function (snapshot) {
    const invoiceId = snapshot['Invoice ID'];
    if (!inScope[invoiceId]) return;
    const byId = netQtyByInvoiceProduct[invoiceId] || {};
    const bundleId = snapshot['Bundle Product ID'];
    if (!Object.prototype.hasOwnProperty.call(byId, bundleId)) return;
    const sets = Number(byId[bundleId]) || 0;
    const componentId = snapshot['Component Product ID'];
    addInvoiceProductQty_(netQtyByInvoiceProduct, invoiceId, componentId, sets * (Number(snapshot['Quantity Per Set']) || 0));
  });
  saleBundleSnapshots.forEach(function (snapshot) {
    const invoiceId = snapshot['Invoice ID'];
    if (netQtyByInvoiceProduct[invoiceId]) delete netQtyByInvoiceProduct[invoiceId][snapshot['Bundle Product ID']];
  });
  const missing = sales.filter(function (s) {
    const id = s['Invoice ID'];
    const required = netQtyByInvoiceProduct[id] || {};
    const productIds = Object.keys(required);
    if (!productIds.length) return true;
    return productIds.some(function (productId) {
      const netQty = Math.max(0, Number(required[productId]) || 0);
      const coveredQty = Number((costQtyByInvoiceProduct[id] || {})[productId]) || 0;
      return coveredQty + 0.0000001 < netQty;
    });
  });

  const result = {
    range: range,
    totals: {
      invoices: sales.length,
      grossSales: grossSales,
      discount: discountTotal,
      returned: returnedTotal,
      netRevenue: netRevenue,
      cogs: cogs,
      grossProfit: grossProfit,
      grossMarginPercent: netRevenue > 0 ? (grossProfit / netRevenue) * 100 : 0,
      expenses: expenses,
      grossPurchaseDiscount: purchaseDiscount.grossPurchaseDiscount,
      returnedPurchaseDiscount: purchaseDiscount.returnedPurchaseDiscount,
      purchaseDiscountIncome: purchaseDiscount.netPurchaseDiscount,
      returnedPurchaseLandedCost: purchaseDiscount.returnedPurchaseLandedCost || 0,
      customerSettlementDiscount: settlementDiscount.customerDiscountGiven,
      supplierSettlementDiscountReceived: settlementDiscount.supplierDiscountReceived,
      settlementDiscountNetImpact: settlementDiscount.netProfitImpact,
      netProfit: netProfit,
      netMarginPercent: netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0
    },
    coverage: {
      invoicesInRange: sales.length,
      invoicesWithLotData: sales.length - missing.length,
      invoicesMissingLotData: missing.length,
      missingSample: missing.slice(0, 10).map(function (s) {
        return {
          invoiceId: s['Invoice ID'],
          date: safeDateOnly_(s['Date']),
          grandTotal: Number(s['Grand Total']) || 0
        };
      })
    },
    byProduct: sortedByDesc_(byProduct, 'profit'),
    expenseByCategory: sortedByDesc_(expenseByCategory, 'amount')
  };

  try {
    const raw = JSON.stringify(result);
    if (raw.length <= 90000) CacheService.getScriptCache().put(cacheKey, raw, 30);
  } catch (e) {}
  return result;
}

function getProfitReport(token, filters) {
  try {
    requirePermission_(token, 'reports', 'view');
    const result = computeProfit_(reportRange_(filters));
    result.topProducts = result.byProduct.slice(0, 15);
    result.lossMakers = result.byProduct.filter(function (p) { return p.profit < 0; }).slice(0, 10);
    return ok_(result);
  } catch (err) {
    logError_('getProfitReport', err);
    return fail_(err.message);
  }
}

// ----------------------------------------- Sweet Factory & Damage Report

function getSweetFactoryReport(token, filters) {
  try {
    requirePermission_(token, 'reports', 'view');
    const range = reportRange_(filters);

    const milks = activeRows_('FACTORY_MILK_PURCHASES').filter(function (r) {
      return inRange_(safeDateOnly_(r['Date']), range);
    });
    const sweetBatches = activeRows_('FACTORY_SWEET_BATCHES').filter(function (r) {
      return inRange_(safeDateOnly_(r['Date']), range);
    });
    const doiBatches = activeRows_('FACTORY_DOI_BATCHES').filter(function (r) {
      return inRange_(safeDateOnly_(r['Date']), range);
    });
    const dispatches = activeRows_('FACTORY_DISPATCHES').filter(function (r) {
      return inRange_(safeDateOnly_(r['Date']), range);
    });
    const damages = activeRows_('DAMAGE_LOGS').filter(function (r) {
      return inRange_(safeDateOnly_(r['Date']), range);
    });

    const totals = {
      sweetMilkKg: 0,
      sweetMilkMon: 0,
      sweetMilkAmount: 0,
      sweetMilkDamagedKg: 0,
      chhanaKg: 0,
      chhanaYieldPct: 0,
      sweetMadeKg: 0,
      sweetFactoryDamageKg: 0,
      sweetDispatchedKg: 0,
      sweetDispatchCost: 0,
      doiMilkKg: 0,
      doiMilkMon: 0,
      doiMilkAmount: 0,
      doiMilkDamagedKg: 0,
      doiPotsMade: 0,
      doiFactoryDamagePcs: 0,
      doiDispatchedPcs: 0,
      doiDispatchCost: 0,
      totalDispatchCost: 0,
      factorySweetsDamageLoss: 0,
      factoryDoiDamageLoss: 0,
      factoryDamageLoss: 0,
      shopSweetsDamageLoss: 0,
      shopDoiDamageLoss: 0,
      shopDamageLoss: 0,
      totalDamageLoss: 0,
      reworkRecoveredValue: 0,
      liveFactoryInventoryValue: typeof getFactoryInventoryValue_ === 'function' ? getFactoryInventoryValue_() : 0
    };

    const byDay = {};
    function dayBucket_(dateStr) {
      if (!byDay[dateStr]) {
        byDay[dateStr] = {
          date: dateStr,
          sweetMilkKg: 0,
          chhanaKg: 0,
          sweetMadeKg: 0,
          doiMilkKg: 0,
          doiPotsMade: 0,
          dispatchedSweetKg: 0,
          dispatchedDoiPcs: 0,
          factoryDamageLoss: 0,
          shopDamageLoss: 0,
          reworkRecoveredValue: 0
        };
      }
      return byDay[dateStr];
    }

    milks.forEach(function (m) {
      const day = safeDateOnly_(m['Date']);
      const kg = Number(m['Milk Kg']) || 0;
      const amt = Number(m['Total Amount']) || 0;
      const d = dayBucket_(day);
      if (m['Side'] === 'Doi') {
        totals.doiMilkKg = roundMoney_(totals.doiMilkKg + kg);
        totals.doiMilkAmount = roundMoney_(totals.doiMilkAmount + amt);
        d.doiMilkKg = roundMoney_(d.doiMilkKg + kg);
      } else {
        totals.sweetMilkKg = roundMoney_(totals.sweetMilkKg + kg);
        totals.sweetMilkAmount = roundMoney_(totals.sweetMilkAmount + amt);
        d.sweetMilkKg = roundMoney_(d.sweetMilkKg + kg);
      }
    });
    totals.sweetMilkMon = roundMoney_(totals.sweetMilkKg / 40);
    totals.doiMilkMon = roundMoney_(totals.doiMilkKg / 40);

    const sweetsByItem = {};
    function sweetBucket_(name) {
      const key = String(name || 'Misti');
      if (!sweetsByItem[key]) {
        sweetsByItem[key] = {
          label: key,
          milkUsedKg: 0,
          chhanaKg: 0,
          madeKg: 0,
          factoryDamagedKg: 0,
          dispatchedKg: 0,
          shopDamagedKg: 0,
          milkCost: 0
        };
      }
      return sweetsByItem[key];
    }

    sweetBatches.forEach(function (b) {
      const day = safeDateOnly_(b['Date']);
      const chhana = Number(b['Chhana Kg']) || 0;
      const made = Number(b['Made Kg']) || 0;
      const milkUsed = Number(b['Milk Used Kg']) || 0;
      const milkCost = Number(b['Milk Cost']) || 0;
      totals.chhanaKg = roundMoney_(totals.chhanaKg + chhana);
      totals.sweetMadeKg = roundMoney_(totals.sweetMadeKg + made);

      const d = dayBucket_(day);
      d.chhanaKg = roundMoney_(d.chhanaKg + chhana);
      d.sweetMadeKg = roundMoney_(d.sweetMadeKg + made);

      const sb = sweetBucket_(b['Sweet Name']);
      sb.milkUsedKg = roundMoney_(sb.milkUsedKg + milkUsed);
      sb.chhanaKg = roundMoney_(sb.chhanaKg + chhana);
      sb.madeKg = roundMoney_(sb.madeKg + made);
      sb.milkCost = roundMoney_(sb.milkCost + milkCost);
    });
    totals.chhanaYieldPct = totals.sweetMilkKg > 0
      ? roundMoney_((totals.chhanaKg / totals.sweetMilkKg) * 100)
      : 0;

    const doiByTypeMap = {};
    if (typeof NOBABI_DOI_POT_TYPES !== 'undefined' && Array.isArray(NOBABI_DOI_POT_TYPES)) {
      NOBABI_DOI_POT_TYPES.forEach(function (t) {
        doiByTypeMap[t.name] = {
          label: t.name,
          potsMade: 0,
          factoryDamaged: 0,
          dispatched: 0,
          shopDamaged: 0,
          milkCost: 0
        };
      });
    }
    function doiBucket_(name) {
      const key = String(name || 'Other Doi');
      if (!doiByTypeMap[key]) {
        doiByTypeMap[key] = {
          label: key,
          potsMade: 0,
          factoryDamaged: 0,
          dispatched: 0,
          shopDamaged: 0,
          milkCost: 0
        };
      }
      return doiByTypeMap[key];
    }

    doiBatches.forEach(function (b) {
      const day = safeDateOnly_(b['Date']);
      const pots = Number(b['Pots Made']) || 0;
      const milkCost = Number(b['Milk Cost']) || 0;
      totals.doiPotsMade = roundMoney_(totals.doiPotsMade + pots);

      const d = dayBucket_(day);
      d.doiPotsMade = roundMoney_(d.doiPotsMade + pots);

      const db = doiBucket_(b['Doi Type']);
      db.potsMade = roundMoney_(db.potsMade + pots);
      db.milkCost = roundMoney_(db.milkCost + milkCost);
    });

    dispatches.forEach(function (r) {
      const day = safeDateOnly_(r['Date']);
      const qty = Number(r['Quantity']) || 0;
      const cost = Number(r['Total Cost']) || 0;
      const d = dayBucket_(day);
      if (r['Side'] === 'Doi') {
        totals.doiDispatchedPcs = roundMoney_(totals.doiDispatchedPcs + qty);
        totals.doiDispatchCost = roundMoney_(totals.doiDispatchCost + cost);
        d.dispatchedDoiPcs = roundMoney_(d.dispatchedDoiPcs + qty);
        doiBucket_(r['Item Name']).dispatched = roundMoney_(doiBucket_(r['Item Name']).dispatched + qty);
      } else {
        totals.sweetDispatchedKg = roundMoney_(totals.sweetDispatchedKg + qty);
        totals.sweetDispatchCost = roundMoney_(totals.sweetDispatchCost + cost);
        d.dispatchedSweetKg = roundMoney_(d.dispatchedSweetKg + qty);
        sweetBucket_(r['Item Name']).dispatchedKg = roundMoney_(sweetBucket_(r['Item Name']).dispatchedKg + qty);
      }
    });
    totals.totalDispatchCost = roundMoney_(totals.sweetDispatchCost + totals.doiDispatchCost);

    const damageBuckets = {
      'Factory|Doi':    { label: 'Factory Damage - Doi',    location: 'Factory', side: 'Doi',    entries: 0, milkKg: 0, finishedQty: 0, unit: 'pcs', lossAmount: 0, reworkRecoveryValue: 0 },
      'Factory|Sweets': { label: 'Factory Damage - Sweets', location: 'Factory', side: 'Sweets', entries: 0, milkKg: 0, finishedQty: 0, unit: 'kg',  lossAmount: 0, reworkRecoveryValue: 0 },
      'Shop|Sweets':    { label: 'Shop Damage - Sweets',    location: 'Shop',    side: 'Sweets', entries: 0, milkKg: 0, finishedQty: 0, unit: 'kg',  lossAmount: 0, reworkRecoveryValue: 0 },
      'Shop|Doi':       { label: 'Shop Damage - Doi',       location: 'Shop',    side: 'Doi',    entries: 0, milkKg: 0, finishedQty: 0, unit: 'pcs', lossAmount: 0, reworkRecoveryValue: 0 }
    };

    const damageLogRows = damages.map(function (dmg) {
      const day = safeDateOnly_(dmg['Date']);
      const loc = dmg['Location'] === 'Shop' ? 'Shop' : 'Factory';
      const side = dmg['Side'] === 'Doi' ? 'Doi' : 'Sweets';
      const stage = String(dmg['Damage Stage'] || '');
      const resolution = String(dmg['Resolution'] || 'Write_Off');
      const qty = Number(dmg['Quantity']) || 0;
      const loss = Number(dmg['Loss Amount']) || 0;
      const rec = Number(dmg['Rework Recovery Value']) || 0;
      const d = dayBucket_(day);
      const bucket = damageBuckets[loc + '|' + side];

      bucket.entries++;
      bucket.lossAmount = roundMoney_(bucket.lossAmount + loss);
      bucket.reworkRecoveryValue = roundMoney_(bucket.reworkRecoveryValue + rec);
      totals.reworkRecoveredValue = roundMoney_(totals.reworkRecoveredValue + rec);
      d.reworkRecoveredValue = roundMoney_(d.reworkRecoveredValue + rec);

      if (loc === 'Factory') {
        totals.factoryDamageLoss = roundMoney_(totals.factoryDamageLoss + loss);
        d.factoryDamageLoss = roundMoney_(d.factoryDamageLoss + loss);
        if (side === 'Doi') {
          totals.factoryDoiDamageLoss = roundMoney_(totals.factoryDoiDamageLoss + loss);
          if (stage === 'Raw_Milk_Failed') {
            totals.doiMilkDamagedKg = roundMoney_(totals.doiMilkDamagedKg + qty);
            bucket.milkKg = roundMoney_(bucket.milkKg + qty);
          } else {
            totals.doiFactoryDamagePcs = roundMoney_(totals.doiFactoryDamagePcs + qty);
            bucket.finishedQty = roundMoney_(bucket.finishedQty + qty);
            doiBucket_(dmg['Item Name']).factoryDamaged = roundMoney_(doiBucket_(dmg['Item Name']).factoryDamaged + qty);
          }
        } else {
          totals.factorySweetsDamageLoss = roundMoney_(totals.factorySweetsDamageLoss + loss);
          if (stage === 'Raw_Milk_Failed') {
            totals.sweetMilkDamagedKg = roundMoney_(totals.sweetMilkDamagedKg + qty);
            bucket.milkKg = roundMoney_(bucket.milkKg + qty);
          } else {
            totals.sweetFactoryDamageKg = roundMoney_(totals.sweetFactoryDamageKg + qty);
            bucket.finishedQty = roundMoney_(bucket.finishedQty + qty);
            sweetBucket_(dmg['Item Name']).factoryDamagedKg = roundMoney_(sweetBucket_(dmg['Item Name']).factoryDamagedKg + qty);
          }
        }
      } else {
        totals.shopDamageLoss = roundMoney_(totals.shopDamageLoss + loss);
        d.shopDamageLoss = roundMoney_(d.shopDamageLoss + loss);
        bucket.finishedQty = roundMoney_(bucket.finishedQty + qty);
        if (side === 'Doi') {
          totals.shopDoiDamageLoss = roundMoney_(totals.shopDoiDamageLoss + loss);
          doiBucket_(dmg['Item Name']).shopDamaged = roundMoney_(doiBucket_(dmg['Item Name']).shopDamaged + qty);
        } else {
          totals.shopSweetsDamageLoss = roundMoney_(totals.shopSweetsDamageLoss + loss);
          sweetBucket_(dmg['Item Name']).shopDamagedKg = roundMoney_(sweetBucket_(dmg['Item Name']).shopDamagedKg + qty);
        }
      }

      return {
        damageId: dmg['Damage ID'],
        date: day,
        location: loc,
        side: side,
        stage: stage,
        resolution: resolution,
        itemName: dmg['Item Name'] || '',
        qty: qty,
        unit: dmg['Unit'] || (side === 'Doi' ? 'pcs' : 'kg'),
        lossAmount: loss,
        reworkRecoveryValue: rec,
        reworkOutputBatchId: dmg['Rework Output Batch ID'] || '',
        reworkOutputItemName: dmg['Rework Output Item Name'] || '',
        reworkOutputQty: Number(dmg['Rework Output Qty']) || 0,
        reason: dmg['Reason'] || ''
      };
    }).sort(function (a, b) {
      return String(b.date + '|' + b.damageId).localeCompare(String(a.date + '|' + a.damageId));
    });

    totals.totalDamageLoss = roundMoney_(totals.factoryDamageLoss + totals.shopDamageLoss);

    const damageByBucket = Object.keys(damageBuckets).map(function (k) {
      const b = damageBuckets[k];
      const parts = [];
      if (b.milkKg > 0) parts.push(b.milkKg + ' kg milk');
      if (b.finishedQty > 0) parts.push(b.finishedQty + ' ' + b.unit);
      return {
        label: b.label,
        location: b.location,
        side: b.side,
        entries: b.entries,
        milkKg: b.milkKg,
        finishedQty: b.finishedQty,
        qtySummary: parts.length ? parts.join(' + ') : '0',
        lossAmount: b.lossAmount,
        reworkRecoveryValue: b.reworkRecoveryValue
      };
    });

    return ok_({
      range: range,
      totals: totals,
      damageByBucket: damageByBucket,
      doiByType: Object.keys(doiByTypeMap).map(function (k) { return doiByTypeMap[k]; }),
      sweetsByItem: sortedByDesc_(sweetsByItem, 'madeKg'),
      byDay: Object.keys(byDay).sort().map(function (k) { return byDay[k]; }),
      damageLogs: damageLogRows
    });
  } catch (err) {
    logError_('getSweetFactoryReport', err);
    return fail_(err.message);
  }
}

// -------------------------------------------------------- Balance Sheet

function getBalanceSheetReport(token) {
  try {
    requirePermission_(token, 'reports', 'view');

    const cashRows = activeRows_('CASH_BOOK');
    const cash = getCashBalance_(cashRows);

    const allBankAccounts = getAllRows_('BANK_ACCOUNTS');
    let bank = 0, mobileBanking = 0, openingBank = 0;
    allBankAccounts.forEach(function (b) {
      openingBank = roundMoney_(openingBank + (Number(b['Opening Balance']) || 0));
      if (b['Status'] === 'Inactive' && Math.abs(Number(b['Current Balance']) || 0) <= 0.004) return;
      const bal = roundMoney_(Number(b['Current Balance']) || 0);
      if (sanitizeAccountType_(b['Account Type']) === 'Mobile Banking') mobileBanking = roundMoney_(mobileBanking + bal);
      else bank = roundMoney_(bank + bal);
    });

    const inventory = getInventoryValueAtCost_();
    const factoryInventory = typeof getFactoryInventoryValue_ === 'function'
      ? getFactoryInventoryValue_()
      : 0;
    const gwalaDadonReceivable = typeof getGwalaDadonTotalBalance_ === 'function'
      ? getGwalaDadonTotalBalance_()
      : 0;

    let customerReceivable = 0, customerAdvance = 0, openingCustomerNet = 0;
    getAllRows_('CUSTOMERS').forEach(function (c) {
      openingCustomerNet = roundMoney_(openingCustomerNet + (Number(c['Opening Balance']) || 0));
      if (isDeleted_(c)) return;
      const due = roundMoney_(Number(c['Current Due']) || 0);
      if (due >= 0) customerReceivable = roundMoney_(customerReceivable + due);
      else customerAdvance = roundMoney_(customerAdvance + Math.abs(due));
    });

    let supplierPayable = 0, supplierAdvance = 0, openingSupplierNet = 0;
    getAllRows_('SUPPLIERS').forEach(function (s) {
      openingSupplierNet = roundMoney_(openingSupplierNet + (Number(s['Opening Balance']) || 0));
      if (isDeleted_(s)) return;
      const due = roundMoney_(Number(s['Current Due']) || 0);
      if (due >= 0) supplierPayable = roundMoney_(supplierPayable + due);
      else supplierAdvance = roundMoney_(supplierAdvance + Math.abs(due));
    });

    let vendorPayable = 0, vendorReceivable = 0;
    activeRows_('VENDORS').forEach(function (v) {
      const due = roundMoney_(Number(v['Current Due']) || 0);
      const rec = roundMoney_(Number(v['Current Receivable']) || 0);
      if (due >= 0) vendorPayable = roundMoney_(vendorPayable + due);
      else vendorReceivable = roundMoney_(vendorReceivable + Math.abs(due));
      if (rec >= 0) vendorReceivable = roundMoney_(vendorReceivable + rec);
      else vendorPayable = roundMoney_(vendorPayable + Math.abs(rec));
    });

    const financeTxns = activeRows_('FINANCE_TRANSACTIONS');
    const financeSummary = financeBalanceSummary_(financeTxns);
    const borrowerReceivable = financeSummary.borrowerReceivable;
    const lenderCredit = financeSummary.lenderCredit;
    const ownerAdvance = financeSummary.ownerAdvance;
    const outstandingLoan = financeSummary.outstandingLoan;
    const borrowerCredit = financeSummary.borrowerCredit;
    const ownerCapital = financeSummary.ownerCapital;

    const totalAssets = roundMoney_(
      cash + bank + mobileBanking + inventory + factoryInventory + gwalaDadonReceivable +
      customerReceivable + supplierAdvance + vendorReceivable +
      borrowerReceivable + lenderCredit + ownerAdvance
    );
    const totalLiabilities = roundMoney_(
      outstandingLoan + borrowerCredit + supplierPayable + customerAdvance + vendorPayable
    );

    const retainedEarnings = roundMoney_(
      computeProfit_({ from: '1900-01-01', to: '2999-12-31' }).totals.netProfit
    );

    let openingCash = 0, cashAdjustments = 0;
    cashRows.forEach(function (r) {
      const net = (Number(r['Credit']) || 0) - (Number(r['Debit']) || 0);
      if (r['Type'] === 'Session Open' || r['Type'] === 'Historical Opening') {
        openingCash = roundMoney_(openingCash + net);
      } else if (r['Type'] === 'Day Close Adjustment') {
        cashAdjustments = roundMoney_(cashAdjustments + net);
      }
    });

    const activeProductIds = {};
    const productById = {};
    activeRows_('PRODUCTS').forEach(function (p) {
      if (bundleProductType_(p) === 'Bundle') return;
      activeProductIds[p['Product ID']] = true;
      productById[p['Product ID']] = p;
    });

    let openingStock = 0, stockAdjustments = 0;
    const lotPriceById = {};
    getAllRows_('STOCK_LOTS').forEach(function (l) {
      if (String(l['Status'] || '').toLowerCase() === 'deleted') return;
      if (!activeProductIds[l['Product ID']]) return;
      lotPriceById[l['Lot ID']] = Number(l['Purchase Price']) || 0;
      const src = String(l['Purchase ID'] || '').trim().toUpperCase();
      const origValue = roundMoney_((Number(l['Original Quantity']) || 0) * (Number(l['Purchase Price']) || 0));
      if (src === 'OPENING' || src === 'OPENING-MIGRATION' || src === 'LEGACY' || src.indexOf('OPENING-') === 0) {
        openingStock = roundMoney_(openingStock + origValue);
      } else if (src === 'ADJUSTMENT' || src.indexOf('ADJUSTMENT-') === 0) {
        stockAdjustments = roundMoney_(stockAdjustments + origValue);
      }
    });
    getAllRows_('STOCK_MOVEMENT').forEach(function (m) {
      if (m['Type'] !== 'Adjustment' || m['Reversed By']) return;
      const qtyOut = Number(m['Quantity Out']) || 0;
      if (qtyOut <= 0) return;
      const firstLot = String(m['Lot ID'] || '').split(',')[0].trim();
      const unitCost = (firstLot && lotPriceById[firstLot] !== undefined)
        ? lotPriceById[firstLot]
        : (productById[m['Product ID']] ? (Number(productById[m['Product ID']]['Purchase Price']) || 0) : 0);
      stockAdjustments = roundMoney_(stockAdjustments - qtyOut * unitCost);
    });

    let openingFinanceNet = 0;
    financeTxns.forEach(function (f) {
      const t = financeTransactionType_(f['Transaction Type']);
      if (!t || !t.isOpening) return;
      const amt = Number(f['Amount']) || 0;
      if (t.account === 'borrowerReceivable') openingFinanceNet = roundMoney_(openingFinanceNet + amt);
      else openingFinanceNet = roundMoney_(openingFinanceNet - amt);
    });

    const openingBalanceEquity = roundMoney_(
      openingCash + openingBank + openingStock + openingCustomerNet - openingSupplierNet + openingFinanceNet
    );

    const bankAdjTypes = {
      'Interest Received': true,
      'Bank Charge': true,
      'Cheque Bounced (Received)': true,
      'Cheque Bounced (Issued)': true,
      'Bank Adjustment': true
    };
    const allBankBook = getAllRows_('BANK_BOOK');
    const bankEntryById = {};
    const bankReversalTargets = {};
    allBankBook.forEach(function (r) {
      if (r['Entry ID']) bankEntryById[String(r['Entry ID'])] = r;
      if (r['Reversal Of']) bankReversalTargets[String(r['Reversal Of'])] = true;
    });
    let bankAdjustments = 0;
    allBankBook.forEach(function (r) {
      const manuallyReversed = r['Status'] === 'Reversed' && bankReversalTargets[String(r['Entry ID'] || '')];
      if (r['Status'] === 'Reversed' && !manuallyReversed) return;
      let effectiveType = String(r['Type'] || '');
      if (effectiveType === 'Reversal' && r['Reversal Of'] && bankEntryById[String(r['Reversal Of'])]) {
        effectiveType = String(bankEntryById[String(r['Reversal Of'])]['Type'] || '');
      }
      if (!bankAdjTypes[effectiveType]) return;
      bankAdjustments = roundMoney_(bankAdjustments + (Number(r['Credit']) || 0) - (Number(r['Debit']) || 0));
    });

    const vendorMoveTypes = {
      'Vendor Issue': true, 'Vendor Issue Edit': true, 'Vendor Issue Edit Reversal': true,
      'Vendor Issue Reversed': true, 'Vendor Return Received': true,
      'Vendor Return Received Edit': true, 'Vendor Return Received Reversed': true,
      'Vendor Return': true, 'Vendor Return Reversed': true
    };
    let vendorBilledNet = 0;
    activeRows_('VENDOR_ISSUES').forEach(function (r) {
      vendorBilledNet = roundMoney_(vendorBilledNet + (Number(r['Total Value']) || 0));
    });
    activeRows_('VENDOR_RETURNS_RECEIVED').forEach(function (r) {
      vendorBilledNet = roundMoney_(vendorBilledNet - (Number(r['Total Value']) || 0));
    });
    activeRows_('VENDOR_RETURNS').forEach(function (r) {
      vendorBilledNet = roundMoney_(vendorBilledNet + (Number(r['Total Value']) || 0));
    });
    let vendorCostNet = 0;
    getAllRows_('STOCK_MOVEMENT').forEach(function (m) {
      if (!vendorMoveTypes[String(m['Type'] || '')] || m['Reversed By']) return;
      const qtyDelta = (Number(m['Quantity Out']) || 0) - (Number(m['Quantity In']) || 0);
      if (Math.abs(qtyDelta) < 1e-8) return;
      const firstLot = String(m['Lot ID'] || '').split(',')[0].trim();
      const unitCost = (firstLot && lotPriceById[firstLot] !== undefined)
        ? lotPriceById[firstLot]
        : (productById[m['Product ID']] ? (Number(productById[m['Product ID']]['Purchase Price']) || 0) : 0);
      vendorCostNet = roundMoney_(vendorCostNet + qtyDelta * unitCost);
    });
    const vendorMargin = roundMoney_(vendorBilledNet - vendorCostNet);

    const adjustments = roundMoney_(cashAdjustments + bankAdjustments + stockAdjustments + vendorMargin);
    const totalEquity = roundMoney_(ownerCapital + retainedEarnings + openingBalanceEquity + adjustments);
    const totalLiabilitiesAndEquity = roundMoney_(totalLiabilities + totalEquity);
    const difference = roundMoney_(totalAssets - totalLiabilitiesAndEquity);

    return ok_({
      asOf: formatDate_(new Date()),
      assets: {
        cash: cash,
        bank: bank,
        mobileBanking: mobileBanking,
        inventory: inventory,
        factoryInventory: factoryInventory,
        gwalaDadonReceivable: gwalaDadonReceivable,
        customerReceivable: customerReceivable,
        supplierAdvance: supplierAdvance,
        vendorReceivable: vendorReceivable,
        borrowerReceivable: borrowerReceivable,
        lenderCredit: lenderCredit,
        ownerAdvance: ownerAdvance,
        total: totalAssets
      },
      liabilities: {
        outstandingLoan: outstandingLoan,
        borrowerCredit: borrowerCredit,
        supplierPayable: supplierPayable,
        customerAdvance: customerAdvance,
        vendorPayable: vendorPayable,
        total: totalLiabilities
      },
      equity: {
        ownerCapital: ownerCapital,
        retainedEarnings: retainedEarnings,
        openingBalanceEquity: openingBalanceEquity,
        adjustments: adjustments,
        total: totalEquity
      },
      reconciliation: {
        totalAssets: totalAssets,
        totalLiabilitiesAndEquity: totalLiabilitiesAndEquity,
        difference: difference,
        balanced: Math.abs(difference) < 0.01
      }
    });
  } catch (err) {
    logError_('getBalanceSheetReport', err);
    return fail_(err.message);
  }
}

function getBalanceSheetDiagnostics(token) {
  try {
    requirePermission_(token, 'reports', 'view');
    const checks = [];

    const cashRows = activeRows_('CASH_BOOK');
    let histCashCount = 0, histCashNet = 0;
    const cashByType = {};
    cashRows.forEach(function (r) {
      const t = String(r['Type'] || 'Blank');
      const net = (Number(r['Credit']) || 0) - (Number(r['Debit']) || 0);
      if (!cashByType[t]) cashByType[t] = { count: 0, net: 0 };
      cashByType[t].count++;
      cashByType[t].net = roundMoney_(cashByType[t].net + net);
      if (t === 'Historical Opening') { histCashCount++; histCashNet = roundMoney_(histCashNet + net); }
    });
    if (histCashCount > 0) {
      checks.push({
        category: 'Legacy Historical Opening Cash (BUG-03)',
        count: histCashCount,
        amount: histCashNet,
        detail: 'Run Nobabi Sweets ERP -> Repair Historical Opening Cash (Preview) in Google Sheet.'
      });
    }

    const activeProducts = {};
    activeRows_('PRODUCTS').forEach(function (p) {
      if (bundleProductType_(p) !== 'Bundle') activeProducts[p['Product ID']] = p;
    });
    const lotQtyByProd = {};
    let oversoldCount = 0, oversoldVal = 0, unpricedCount = 0, deletedProdLotVal = 0;
    getAllRows_('STOCK_LOTS').forEach(function (l) {
      if (String(l['Status'] || '').toLowerCase() === 'deleted') return;
      const rem = Number(l['Remaining Quantity']) || 0;
      const price = Number(l['Purchase Price']) || 0;
      const pid = l['Product ID'];
      if (!activeProducts[pid]) {
        if (Math.abs(rem) > 0) deletedProdLotVal = roundMoney_(deletedProdLotVal + rem * price);
        return;
      }
      lotQtyByProd[pid] = (lotQtyByProd[pid] || 0) + rem;
      if (rem < 0) { oversoldCount++; oversoldVal = roundMoney_(oversoldVal + rem * price); }
      if (rem !== 0 && price === 0) unpricedCount++;
    });
    if (oversoldCount > 0) {
      checks.push({
        category: 'Negative / Oversold Stock Lots',
        count: oversoldCount,
        amount: oversoldVal,
        detail: 'Run Nobabi Sweets ERP -> Repair Oversold Stock Lots (Preview) in Google Sheet.'
      });
    }
    if (unpricedCount > 0) {
      checks.push({
        category: 'Zero-Cost Stock Lots (Purchase Price = 0)',
        count: unpricedCount,
        amount: 0,
        detail: 'Lots with stock but 0 cost understate Inventory/COGS.'
      });
    }
    if (Math.abs(deletedProdLotVal) > 0.004) {
      checks.push({
        category: 'Non-Zero Lots on Deleted Products',
        count: 1,
        amount: deletedProdLotVal,
        detail: 'Deleted products still hold active lot value.'
      });
    }

    let stockMismatchCount = 0, stockMismatchQty = 0;
    Object.keys(activeProducts).forEach(function (pid) {
      const p = activeProducts[pid];
      const cur = Number(p['Current Stock']) || 0;
      const lotSum = lotQtyByProd[pid] || 0;
      if (Math.abs(cur - lotSum) > 0.0001) {
        stockMismatchCount++;
        stockMismatchQty += (cur - lotSum);
      }
    });
    if (stockMismatchCount > 0) {
      checks.push({
        category: 'Product Current Stock != Lot Sum',
        count: stockMismatchCount,
        amount: roundMoney_(stockMismatchQty),
        detail: 'Stock qty differs from STOCK_LOTS remaining across ' + stockMismatchCount + ' product(s).'
      });
    }

    const lifetimeProfit = computeProfit_({ from: '1900-01-01', to: '2999-12-31' });
    if (lifetimeProfit.coverage.invoicesMissingLotData > 0) {
      checks.push({
        category: 'Sales Invoices Missing FIFO Lot COGS',
        count: lifetimeProfit.coverage.invoicesMissingLotData,
        amount: 0,
        detail: lifetimeProfit.coverage.invoicesMissingLotData + ' of ' + lifetimeProfit.coverage.invoicesInRange + ' invoices lack full SALE_ITEM_LOTS rows.'
      });
    }

    const bankBookNet = {};
    const allBankBook = getAllRows_('BANK_BOOK');
    const bankReversalTargets = {};
    allBankBook.forEach(function (r) { if (r['Reversal Of']) bankReversalTargets[String(r['Reversal Of'])] = true; });
    allBankBook.forEach(function (r) {
      const id = String(r['Bank Account ID'] || '');
      if (!id) return;
      const manuallyReversed = r['Status'] === 'Reversed' && bankReversalTargets[String(r['Entry ID'] || '')];
      if (r['Status'] === 'Reversed' && !manuallyReversed) return;
      if (String(r['Type'] || '') === 'Opening Balance') return;
      bankBookNet[id] = roundMoney_((bankBookNet[id] || 0) + (Number(r['Credit']) || 0) - (Number(r['Debit']) || 0));
    });
    let bankDriftCount = 0, bankDriftTotal = 0;
    getAllRows_('BANK_ACCOUNTS').forEach(function (b) {
      const id = String(b['Bank Account ID'] || '');
      const expected = roundMoney_((Number(b['Opening Balance']) || 0) + (bankBookNet[id] || 0));
      const actual = roundMoney_(Number(b['Current Balance']) || 0);
      if (Math.abs(actual - expected) > 0.01) {
        bankDriftCount++;
        bankDriftTotal = roundMoney_(bankDriftTotal + (actual - expected));
      }
    });
    if (bankDriftCount > 0) {
      checks.push({
        category: 'Bank Current Balance != Bank Book',
        count: bankDriftCount,
        amount: bankDriftTotal,
        detail: bankDriftCount + ' bank account(s) have stored Current Balance differing from Opening + Bank Book.'
      });
    }

    const custLedNet = {};
    activeRows_('CUSTOMER_LEDGER').forEach(function (l) {
      if (String(l['Type'] || '') === 'Opening Balance') return;
      const id = String(l['Customer ID'] || '');
      custLedNet[id] = roundMoney_((custLedNet[id] || 0) + (Number(l['Debit']) || 0) - (Number(l['Credit']) || 0));
    });
    let custDriftCount = 0, custDriftTotal = 0;
    activeRows_('CUSTOMERS').forEach(function (c) {
      const id = String(c['Customer ID'] || '');
      const expected = roundMoney_((Number(c['Opening Balance']) || 0) + (custLedNet[id] || 0));
      const actual = roundMoney_(Number(c['Current Due']) || 0);
      if (Math.abs(actual - expected) > 0.01) {
        custDriftCount++;
        custDriftTotal = roundMoney_(custDriftTotal + (actual - expected));
      }
    });
    if (custDriftCount > 0) {
      checks.push({
        category: 'Customer Current Due != Ledger',
        count: custDriftCount,
        amount: custDriftTotal,
        detail: custDriftCount + ' customer(s) have Current Due differing from Opening + Customer Ledger.'
      });
    }

    const supLedNet = {};
    activeRows_('SUPPLIER_LEDGER').forEach(function (l) {
      if (String(l['Type'] || '') === 'Opening Balance') return;
      const id = String(l['Supplier ID'] || '');
      supLedNet[id] = roundMoney_((supLedNet[id] || 0) + (Number(l['Debit']) || 0) - (Number(l['Credit']) || 0));
    });
    let supDriftCount = 0, supDriftTotal = 0;
    activeRows_('SUPPLIERS').forEach(function (s) {
      const id = String(s['Supplier ID'] || '');
      const expected = roundMoney_((Number(s['Opening Balance']) || 0) + (supLedNet[id] || 0));
      const actual = roundMoney_(Number(s['Current Due']) || 0);
      if (Math.abs(actual - expected) > 0.01) {
        supDriftCount++;
        supDriftTotal = roundMoney_(supDriftTotal + (actual - expected));
      }
    });
    if (supDriftCount > 0) {
      checks.push({
        category: 'Supplier Current Due != Ledger',
        count: supDriftCount,
        amount: supDriftTotal,
        detail: supDriftCount + ' supplier(s) have Current Due differing from Opening + Supplier Ledger.'
      });
    }

    const cashTypes = Object.keys(cashByType).map(function (t) {
      return { type: t, count: cashByType[t].count, net: cashByType[t].net };
    }).sort(function (a, b) { return Math.abs(b.net) - Math.abs(a.net); });

    return ok_({ checks: checks, cashTypes: cashTypes });
  } catch (err) {
    logError_('getBalanceSheetDiagnostics', err);
    return fail_(err.message);
  }
}
