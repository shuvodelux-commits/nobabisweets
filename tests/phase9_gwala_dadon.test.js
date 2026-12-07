'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnvironment, mustOk } = require('./helpers/gasHarness');

test('Phase 9: Gwala Dadon Advance (Cash & Bank) -> Milk Due -> Bill Settlement with Dadon Deduction -> Dadon Refund keeps Balance Sheet at 0.00 & zero ledger drift', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-07T09:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 100000, 'Morning cash'));
  const bank = mustOk(ctx.addBankAccount(token, { name: 'Nobabi bKash', bankName: 'bKash', openingBalance: 50000, accountType: 'Mobile Banking' }));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Raju Gwala', phone: '01711000999', openingBalance: 0 }));
  advanceSeconds(5);

  // 1. Give 30,000 Cash Dadon + 20,000 bKash Dadon = 50,000 Dadon receivable
  const adv1 = mustOk(ctx.giveGwalaDadon(token, {
    supplierId: gwala.id, date: '2026-12-07', amount: 30000, paymentMethod: 'Cash', notes: 'Seasonal cash dadon'
  }));
  assert.equal(adv1.dadonBalance, 30000);
  advanceSeconds(5);

  const adv2 = mustOk(ctx.giveGwalaDadon(token, {
    supplierId: gwala.id, date: '2026-12-07', amount: 20000, paymentMethod: 'Mobile Banking', bankAccountId: bank.id, notes: 'bKash dadon'
  }));
  assert.equal(adv2.dadonBalance, 50000);
  assert.equal(ctx.getCashBalance_(), 70000);

  let bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.gwalaDadonReceivable, 50000);
  assert.equal(bs.assets.cash, 70000);
  assert.equal(bs.assets.mobileBanking, 30000);
  assert.equal(bs.reconciliation.difference, 0, 'Giving Dadon via Cash & MFS must keep Balance Sheet at 0.00');
  advanceSeconds(5);

  // 2. Buy 4 Mon (160 kg) Sweets Milk on full Due @ 75 = 12,000 payable
  const milk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-07', supplierId: gwala.id,
    monQty: 4, ratePerKg: 75, paidAmount: 0, paymentMethod: 'Due', notes: 'Weekly milk delivery'
  }));
  assert.equal(milk.dueAmount, 12000);
  advanceSeconds(5);

  // 3. Settle Gwala's 12,000 milk bill: deduct 5,000 from Dadon + pay 7,000 Cash
  const setRes = mustOk(ctx.settleGwalaBillWithDadon(token, {
    supplierId: gwala.id, date: '2026-12-07',
    dadonDeduct: 5000, cashPaid: 7000, paymentMethod: 'Cash',
    periodFrom: '2026-12-01', periodTo: '2026-12-07', notes: 'Weekly bill settled'
  }));
  assert.equal(setRes.totalSettled, 12000);
  assert.equal(setRes.dadonBalance, 45000);
  assert.equal(setRes.supplierDueAfter, 0);
  assert.equal(ctx.getCashBalance_(), 63000);

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.gwalaDadonReceivable, 45000);
  assert.equal(bs.liabilities.supplierPayable, 0);
  assert.equal(bs.reconciliation.difference, 0, 'Bill settlement with Dadon deduction must keep Balance Sheet at 0.00');
  advanceSeconds(5);

  // 4. Receive 10,000 Dadon Refund back via Mobile Banking -> Dadon balance drops to 35,000
  const refRes = mustOk(ctx.recordGwalaDadonRefund(token, {
    supplierId: gwala.id, date: '2026-12-07', amount: 10000,
    paymentMethod: 'Mobile Banking', bankAccountId: bank.id, notes: 'Partial dadon returned'
  }));
  assert.equal(refRes.dadonBalance, 35000);

  bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.gwalaDadonReceivable, 35000);
  assert.equal(bs.assets.mobileBanking, 40000);
  assert.equal(bs.reconciliation.difference, 0, 'Dadon refund must keep Balance Sheet at 0.00');
  assert.equal(bs.reconciliation.balanced, true);

  // Diagnostics confirm zero Supplier/Bank ledger drift
  const diag = mustOk(ctx.getBalanceSheetDiagnostics(token));
  assert.equal(diag.checks.length, 0, 'Balance Sheet diagnostics must show zero drift checks');

  // Verify Gwala Dadon summary & passbook totals
  const summary = mustOk(ctx.getGwalaDadonSummary(token, { dateFrom: '2026-12-07', dateTo: '2026-12-07' }));
  assert.equal(summary.totals.totalDadonOutstanding, 35000);
  assert.equal(summary.totals.periodAdvanceGiven, 50000);
  assert.equal(summary.totals.periodDeducted, 5000);
  assert.equal(summary.totals.periodCashPaid, 7000);
  assert.equal(summary.totals.periodRefunded, 10000);
  assert.equal(summary.entries.length, 4);

  // Verify Day Book has Gwala Dadon entries with ZERO duplicate Bank or Supplier Payment rows!
  const db = mustOk(ctx.getDayBookTransactions(token, { dateFrom: '2026-12-07', dateTo: '2026-12-07' }));
  const dadonRows = db.rows.filter(r => r.module === 'Gwala Dadon');
  assert.equal(dadonRows.length, 4);
  assert.equal(db.rows.filter(r => r.module === 'Bank').length, 0, 'Bank-paid Dadon must not duplicate as standalone Bank row');
  assert.equal(db.rows.filter(r => r.module === 'Supplier Payment').length, 0, 'Dadon Settlement must not duplicate as Supplier Payment row');
  assert.equal(db.totals.cashOut, 37000, '30,000 Cash Dadon + 7,000 Cash Settlement = 37,000');
  assert.equal(db.totals.bankOut, 20000, '20,000 bKash Dadon');
  assert.equal(db.totals.bankIn, 10000, '10,000 bKash Dadon Refund');
});

test('Phase 9: Full Edit & Delete Reversals + Negative-Balance Guard on Gwala Dadon keep Balance Sheet at 0.00', () => {
  const { ctx, token, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-07T11:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 50000, 'Open'));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Edit Gwala', phone: '01711000888', openingBalance: 0 }));
  advanceSeconds(5);

  // 1. Give 25,000 Cash Dadon, buy 10,000 milk on Due, settle with 6,000 Dadon + 4,000 Cash
  const adv = mustOk(ctx.giveGwalaDadon(token, {
    supplierId: gwala.id, date: '2026-12-07', amount: 25000, paymentMethod: 'Cash'
  }));
  mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi', date: '2026-12-07', supplierId: gwala.id,
    milkKg: 100, ratePerKg: 100, paidAmount: 0, paymentMethod: 'Due'
  }));
  const setRes = mustOk(ctx.settleGwalaBillWithDadon(token, {
    supplierId: gwala.id, date: '2026-12-07', dadonDeduct: 6000, cashPaid: 4000, paymentMethod: 'Cash'
  }));
  assert.equal(setRes.dadonBalance, 19000);
  advanceSeconds(5);

  // Guard: deleting the 25,000 advance while 6,000 is deducted must fail cleanly
  const blocked = ctx.deleteGwalaDadonEntry(token, adv.dadonId, 'Try early delete');
  assert.equal(blocked.success, false);

  // 2. Edit Bill Settlement: change from (6,000 Dadon + 4,000 Cash) -> (8,000 Dadon + 2,000 Cash)
  const updSet = mustOk(ctx.updateGwalaDadonEntry(token, setRes.dadonId, {
    dadonDeduct: 8000, cashPaid: 2000, paymentMethod: 'Cash', notes: 'Adjusted deduction'
  }));
  assert.equal(updSet.dadonBalance, 17000);
  assert.equal(ctx.getCashBalance_(), 23000, '50,000 - 25,000 advance - 2,000 cash settlement = 23,000');
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);
  advanceSeconds(5);

  // 3. Edit Advance amount: 25,000 -> 20,000 -> Dadon balance becomes 12,000, Cash becomes 28,000
  const updAdv = mustOk(ctx.updateGwalaDadonEntry(token, adv.dadonId, {
    amount: 20000, paymentMethod: 'Cash', notes: 'Corrected advance'
  }));
  assert.equal(updAdv.dadonBalance, 12000);
  assert.equal(ctx.getCashBalance_(), 28000);
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);
  advanceSeconds(5);

  // 4. Delete Settlement (restores 10,000 Supplier Due + 2,000 Cash + 8,000 Dadon) -> then Delete Advance!
  mustOk(ctx.deleteGwalaDadonEntry(token, setRes.dadonId, 'Undo settlement'));
  assert.equal(ctx.activeRows_('SUPPLIERS').find(s => s['Supplier ID'] === gwala.id)['Current Due'], 10000);
  assert.equal(ctx.getCashBalance_(), 30000);
  assert.equal(mustOk(ctx.getBalanceSheetReport(token)).reconciliation.difference, 0);

  mustOk(ctx.deleteGwalaDadonEntry(token, adv.dadonId, 'Undo advance'));
  assert.equal(ctx.getCashBalance_(), 50000);
  const bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.assets.gwalaDadonReceivable, 0);
  assert.equal(bs.reconciliation.difference, 0, 'Complete Dadon edit & delete unwind must balance to 0.00');
  assert.equal(bs.reconciliation.balanced, true);
});
