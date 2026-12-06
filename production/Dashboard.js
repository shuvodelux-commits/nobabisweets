/**
 * Dashboard.gs
 * ---------------------------------------------------------------------
 * Lightweight operational dashboard only. Detailed analysis belongs in
 * Reports. Extended for Nobabi Sweets ERP with today's Sweets/Doi Milk,
 * Production, Dispatch, Factory/Shop Damage, and live Factory Inventory
 * KPIs.
 * ---------------------------------------------------------------------
 */

function dashboardTodayNetSales_(sales) {
  if (!sales || !sales.length) return 0;
  const saleByInvoice = {};
  let grossSales = 0;
  (sales || []).forEach(function (s) {
    saleByInvoice[s['Invoice ID']] = s;
    grossSales += Number(s['Grand Total']) || 0;
  });

  let returnedTotal = 0;
  activeSalesReturnItems_().forEach(function (ri) {
    const parent = saleByInvoice[ri['Invoice ID']];
    if (!parent) return;
    returnedTotal += economicReturnLineAmount_(ri, parent['Subtotal'], parent['Grand Total']);
  });

  return roundMoney_(grossSales - returnedTotal);
}

function dashboardTodayCollection_(todaySales, customerLedgerRows, today, salesReturns) {
  let total = (todaySales || []).reduce(function (sum, sale) {
    return sum + Math.max(0, Number(sale['Paid Amount']) || 0);
  }, 0);

  (customerLedgerRows || []).forEach(function (row) {
    if (safeDateOnly_(row['Date']) !== today) return;
    const method = row['Payment Method'];
    const isCashBacked = typeof customerSettlementIsCashBackedMethod_ === 'function'
      ? customerSettlementIsCashBackedMethod_(method)
      : (!method || method === 'Cash' || method === 'Bank' || method === 'Mobile Banking');
    if (!isCashBacked) return;

    if (row['Type'] === 'Payment') {
      const rawPayment = row['Payment Amount'];
      let money;
      if (rawPayment !== '' && rawPayment !== null && rawPayment !== undefined) {
        money = Number(rawPayment) || 0;
      } else {
        money = (Number(row['Credit']) || 0) - (Number(row['Discount Amount']) || 0);
      }
      total += Math.max(0, money);
    } else if (row['Type'] === 'Advance Refund') {
      const refund = Number(row['Debit']) || Number(row['Payment Amount']) || 0;
      total -= Math.max(0, refund);
    }
  });

  (salesReturns || []).forEach(function (ret) {
    if (safeDateOnly_(ret['Date']) !== today) return;
    if (ret['Refund Method'] === 'Cash' || isBankLikePaymentMethod_(ret['Refund Method'])) {
      total -= Math.max(0, Number(ret['Total Return Amount']) || 0);
    }
  });

  return roundMoney_(total);
}

/**
 * Today's operating expenses (excludes internal non-cash Factory/Shop Damage
 * write-off rows, which are surfaced separately on the Damage KPI cards).
 */
function dashboardTodayExpense_(rows, today) {
  return roundMoney_((rows || []).reduce(function (sum, row) {
    if (safeDateOnly_(row['Date']) !== today || row['Status'] === 'Cancelled') return sum;
    const method = String(row['Payment Method'] || '');
    if (method === 'Factory Write-Off' || method === 'Inventory Write-Off') return sum;
    return sum + (Number(row['Amount']) || 0);
  }, 0));
}

function dashboardTodayPurchase_(rows, today) {
  const todayPurchases = (rows || []).filter(function (row) {
    return safeDateOnly_(row['Date']) === today;
  });
  if (!todayPurchases.length) return 0;
  const purchaseById = {};
  let gross = 0;
  todayPurchases.forEach(function (p) {
    purchaseById[p['Purchase ID']] = p;
    gross += Number(p['Grand Total']) || 0;
  });
  let returned = 0;
  activePurchaseReturnItems_().forEach(function (ri) {
    const parent = purchaseById[ri['Purchase ID']];
    if (!parent) return;
    returned += economicReturnLineAmount_(ri, parent['Subtotal'], parent['Grand Total']);
  });
  return roundMoney_(gross - returned);
}

/** Daily + live Nobabi Sweets Factory & Damage operational KPIs. */
function dashboardSweetFactoryStats_(today) {
  const milks = activeRows_('FACTORY_MILK_PURCHASES');
  const sweetBatches = activeRows_('FACTORY_SWEET_BATCHES');
  const doiBatches = activeRows_('FACTORY_DOI_BATCHES');
  const dispatches = activeRows_('FACTORY_DISPATCHES');
  const damages = activeRows_('DAMAGE_LOGS');

  const out = {
    todaySweetMilkKg: 0,
    todaySweetMilkMon: 0,
    todaySweetMilkAmount: 0,
    todayChhanaKg: 0,
    todaySweetMadeKg: 0,
    todayDoiMilkKg: 0,
    todayDoiMilkMon: 0,
    todayDoiMilkAmount: 0,
    todayDoiPotsMade: 0,
    todaySweetDispatchedKg: 0,
    todayDoiDispatchedPcs: 0,
    liveSweetFactoryStockKg: 0,
    liveDoiFactoryStockPcs: 0,
    todayFactoryDamageLoss: 0,
    todayFactoryMilkDamagedKg: 0,
    todayFactorySweetDamagedKg: 0,
    todayFactoryDoiDamagedPcs: 0,
    todayShopDamageLoss: 0,
    todayShopSweetDamagedKg: 0,
    todayShopDoiDamagedPcs: 0,
    factoryInventoryValue: typeof getFactoryInventoryValue_ === 'function' ? getFactoryInventoryValue_() : 0
  };

  milks.forEach(function (m) {
    if (safeDateOnly_(m['Date']) !== today) return;
    const kg = Number(m['Milk Kg']) || 0;
    const amt = Number(m['Total Amount']) || 0;
    if (m['Side'] === 'Doi') {
      out.todayDoiMilkKg = roundMoney_(out.todayDoiMilkKg + kg);
      out.todayDoiMilkAmount = roundMoney_(out.todayDoiMilkAmount + amt);
    } else {
      out.todaySweetMilkKg = roundMoney_(out.todaySweetMilkKg + kg);
      out.todaySweetMilkAmount = roundMoney_(out.todaySweetMilkAmount + amt);
    }
  });
  out.todaySweetMilkMon = roundMoney_(out.todaySweetMilkKg / 40);
  out.todayDoiMilkMon = roundMoney_(out.todayDoiMilkKg / 40);

  sweetBatches.forEach(function (b) {
    out.liveSweetFactoryStockKg = roundMoney_(out.liveSweetFactoryStockKg + (Number(b['Factory Stock Kg']) || 0));
    if (safeDateOnly_(b['Date']) !== today) return;
    out.todayChhanaKg = roundMoney_(out.todayChhanaKg + (Number(b['Chhana Kg']) || 0));
    out.todaySweetMadeKg = roundMoney_(out.todaySweetMadeKg + (Number(b['Made Kg']) || 0));
  });

  doiBatches.forEach(function (b) {
    out.liveDoiFactoryStockPcs = roundMoney_(out.liveDoiFactoryStockPcs + (Number(b['Factory Stock Pcs']) || 0));
    if (safeDateOnly_(b['Date']) !== today) return;
    out.todayDoiPotsMade = roundMoney_(out.todayDoiPotsMade + (Number(b['Pots Made']) || 0));
  });

  dispatches.forEach(function (d) {
    if (safeDateOnly_(d['Date']) !== today) return;
    const qty = Number(d['Quantity']) || 0;
    if (d['Side'] === 'Doi') out.todayDoiDispatchedPcs = roundMoney_(out.todayDoiDispatchedPcs + qty);
    else out.todaySweetDispatchedKg = roundMoney_(out.todaySweetDispatchedKg + qty);
  });

  damages.forEach(function (d) {
    if (safeDateOnly_(d['Date']) !== today) return;
    const loss = Number(d['Loss Amount']) || 0;
    const qty = Number(d['Quantity']) || 0;
    if (d['Location'] === 'Factory') {
      out.todayFactoryDamageLoss = roundMoney_(out.todayFactoryDamageLoss + loss);
      if (d['Damage Stage'] === 'Raw_Milk_Failed') out.todayFactoryMilkDamagedKg = roundMoney_(out.todayFactoryMilkDamagedKg + qty);
      else if (d['Side'] === 'Doi') out.todayFactoryDoiDamagedPcs = roundMoney_(out.todayFactoryDoiDamagedPcs + qty);
      else out.todayFactorySweetDamagedKg = roundMoney_(out.todayFactorySweetDamagedKg + qty);
    } else {
      out.todayShopDamageLoss = roundMoney_(out.todayShopDamageLoss + loss);
      if (d['Side'] === 'Doi') out.todayShopDoiDamagedPcs = roundMoney_(out.todayShopDoiDamagedPcs + qty);
      else out.todayShopSweetDamagedKg = roundMoney_(out.todayShopSweetDamagedKg + qty);
    }
  });

  return out;
}

function getDashboardStats(token) {
  try {
    requirePermission_(token, 'dashboard', 'view');
    const today = formatDate_(new Date());

    const sales = activeRows_('SALES');
    const todaySales = sales.filter(function (s) {
      return safeDateOnly_(s['Date']) === today;
    });
    assertUniqueSalesInvoiceIds_(todaySales, 'Dashboard today sales', sales);

    const todaySalesTotal = dashboardTodayNetSales_(todaySales);
    const todayCollectionTotal = dashboardTodayCollection_(todaySales, activeRows_('CUSTOMER_LEDGER'), today, activeRows_('SALES_RETURN'));
    const todayExpenseTotal = dashboardTodayExpense_(activeRows_('EXPENSES'), today);
    const todayPurchaseTotal = dashboardTodayPurchase_(activeRows_('PURCHASES'), today);

    const dueReceivable = activeRows_('CUSTOMERS').reduce(function (sum, c) {
      return sum + Math.max(0, Number(c['Current Due']) || 0);
    }, 0);

    const supplierPayable = activeRows_('SUPPLIERS').reduce(function (sum, s) {
      return sum + Math.max(0, Number(s['Current Due']) || 0);
    }, 0);

    const lowStockCount = activeRows_('PRODUCTS').reduce(function (count, p) {
      if (p['Status'] === 'Inactive') return count;
      if (bundleProductType_(p) === 'Bundle') return count;
      return count + (Number(p['Current Stock']) <= Number(p['Minimum Stock']) ? 1 : 0);
    }, 0);

    const financeSummary = financeBalanceSummary_(activeRows_('FINANCE_TRANSACTIONS'));
    const sweetFactory = dashboardSweetFactoryStats_(today);
    const settings = getSettingsMap_();

    return ok_({
      todaySalesTotal: todaySalesTotal,
      todayCollectionTotal: todayCollectionTotal,
      todayExpenseTotal: todayExpenseTotal,
      todayPurchaseTotal: todayPurchaseTotal,
      dueReceivable: roundMoney_(dueReceivable),
      borrowerReceivable: financeSummary.borrowerReceivable,
      supplierPayable: roundMoney_(supplierPayable),
      outstandingLoan: financeSummary.outstandingLoan,
      cashBalance: getCashBalance_(),
      lowStockCount: lowStockCount,
      sweetFactory: sweetFactory,
      currencySymbol: settings['Currency Symbol'] || ''
    });
  } catch (err) {
    logError_('getDashboardStats', err);
    return fail_(err.message);
  }
}
