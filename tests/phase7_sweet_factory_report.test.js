'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnvironment, mustOk } = require('./helpers/gasHarness');

test('getSweetFactoryReport aggregates date-range Sweets & Doi Milk, Chhana/Misti/6-Pot Doi, Dispatches, and 4-Way Damages accurately', () => {
  const { ctx, token, setTime, advanceSeconds } = createGasEnvironment({ nowIso: '2026-12-01T09:00:00+06:00' });
  mustOk(ctx.startCashSession(token, 100000, 'Open'));
  mustOk(ctx.seedSweetFactoryProducts(token));
  const gwala = mustOk(ctx.addSupplier(token, { name: 'Report Gwala', phone: '01711000333', openingBalance: 0 }));

  // Bootstrap exposes sweetfactory report type
  const boot = mustOk(ctx.getReportsBootstrap(token));
  assert.ok(boot.reportTypes.some(t => t.key === 'sweetfactory'), 'REPORT_TYPES must include sweetfactory');

  // Out-of-range prior-day activity (2026-12-01): 40 kg Sweets Milk -> 10 kg Sandesh (kept in factory)
  const oldMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-01', supplierId: gwala.id,
    milkKg: 40, ratePerKg: 70, paidAmount: 2800, paymentMethod: 'Cash'
  }));
  mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-01', milkPurchaseId: oldMilk.id, milkUsedKg: 40, chhanaKg: 8,
    sweetName: 'Sandesh (সন্দেশ)', madeKg: 10
  }));

  // In-range Day 1 (2026-12-05):
  // 1) Sweets Milk: 4 Mon (160 kg) @ 70 = 11,200 -> 30 kg Chhana -> 50 kg Rosogolla (224/kg)
  //    Factory Finished Sweets Damage: 5 kg (1,120)
  //    Dispatch to Shop: 40 kg (8,960)
  //    Shop Unsold Sweets Damage: 2 kg (448)
  setTime('2026-12-05T10:00:00+06:00');
  const swMilk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Sweets', date: '2026-12-05', supplierId: gwala.id,
    monQty: 4, ratePerKg: 70, paidAmount: 11200, paymentMethod: 'Cash'
  }));
  const swBatch = mustOk(ctx.createSweetBatch(token, {
    date: '2026-12-05', milkPurchaseId: swMilk.id, milkUsedKg: 160, chhanaKg: 30,
    sweetName: 'Rosogolla (রসগোল্লা)', madeKg: 50, karigorName: 'Kalu'
  }));
  mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-05', side: 'Sweets', damageStage: 'Factory_Finished',
    batchId: swBatch.batchId, qty: 5, reason: 'Syrup burned'
  }));
  mustOk(ctx.dispatchFactoryToShop(token, {
    date: '2026-12-05', side: 'Sweets', batchId: swBatch.batchId, qty: 40
  }));
  mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-05', side: 'Sweets', productId: swBatch.productId, qty: 2, reason: 'Unsold expired'
  }));
  advanceSeconds(5);

  // In-range Day 2 (2026-12-06):
  // 2) Doi Milk #1: 80 kg @ 70 = 5,600 -> Doi Not Set (Full Factory Damage = 5,600)
  // 3) Doi Milk #2: 80 kg @ 70 = 5,600 -> Evening 40 pots across 6 types (140/pot)
  //    Dispatch: 10 pots of '1 kg Doi' (1,400) + 3 pots of 'Shahi Doi' (420)
  //    Shop Unsold Doi Damage: 2 pots of '1 kg Doi' (280)
  setTime('2026-12-06T17:00:00+06:00');
  const doiMilkFail = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi', date: '2026-12-06', supplierId: gwala.id,
    monQty: 2, ratePerKg: 70, paidAmount: 5600, paymentMethod: 'Cash'
  }));
  mustOk(ctx.recordFactoryDamage(token, {
    date: '2026-12-06', side: 'Doi', damageStage: 'Raw_Milk_Failed',
    milkPurchaseId: doiMilkFail.id, fullBatch: true, reason: '80 kg Doi not set'
  }));

  const doiMilkOk = mustOk(ctx.createMilkPurchase(token, {
    side: 'Doi', date: '2026-12-06', supplierId: gwala.id,
    monQty: 2, ratePerKg: 70, paidAmount: 5600, paymentMethod: 'Cash'
  }));
  mustOk(ctx.createDoiBatch(token, {
    date: '2026-12-06', shift: 'Evening', milkPurchaseId: doiMilkOk.id, milkUsedKg: 80,
    karigorName: 'Ratan',
    items: [
      { doiType: '2 kg Doi (২ কেজি দই)', potsMade: 5 },
      { doiType: '1 kg Doi (১ কেজি দই)', potsMade: 10 },
      { doiType: 'Sara Doi (সারা দই)', potsMade: 8 },
      { doiType: 'Bati Doi (বাটি দই)', potsMade: 10 },
      { doiType: 'Tok Doi (টক দই)', potsMade: 4 },
      { doiType: 'Shahi Doi (শাহী দই)', potsMade: 3 }
    ]
  }));
  const batch1kg = ctx.activeRows_('FACTORY_DOI_BATCHES').find(b => b['Doi Type'] === '1 kg Doi (১ কেজি দই)');
  const batchShahi = ctx.activeRows_('FACTORY_DOI_BATCHES').find(b => b['Doi Type'] === 'Shahi Doi (শাহী দই)');
  mustOk(ctx.dispatchFactoryToShop(token, { date: '2026-12-06', side: 'Doi', batchId: batch1kg['Batch ID'], qty: 10 }));
  mustOk(ctx.dispatchFactoryToShop(token, { date: '2026-12-06', side: 'Doi', batchId: batchShahi['Batch ID'], qty: 3 }));
  mustOk(ctx.recordShopDamage(token, {
    date: '2026-12-06', side: 'Doi', productId: batch1kg['Product ID'], qty: 2, reason: 'Soured in shop'
  }));

  // Run Sweet Factory & Damage Report strictly for 2026-12-05 .. 2026-12-06 (excludes 2026-12-01!)
  const rep = mustOk(ctx.getSweetFactoryReport(token, { from: '2026-12-05', to: '2026-12-06' }));
  const t = rep.totals;

  assert.equal(t.sweetMilkKg, 160, 'Out-of-range 2026-12-01 milk must be excluded');
  assert.equal(t.sweetMilkMon, 4);
  assert.equal(t.sweetMilkAmount, 11200);
  assert.equal(t.chhanaKg, 30);
  assert.equal(t.chhanaYieldPct, 18.75);
  assert.equal(t.sweetMadeKg, 50);
  assert.equal(t.sweetFactoryDamageKg, 5);
  assert.equal(t.sweetDispatchedKg, 40);
  assert.equal(t.sweetDispatchCost, 8960);

  assert.equal(t.doiMilkKg, 160);
  assert.equal(t.doiMilkMon, 4);
  assert.equal(t.doiMilkAmount, 11200);
  assert.equal(t.doiMilkDamagedKg, 80);
  assert.equal(t.doiPotsMade, 40);
  assert.equal(t.doiDispatchedPcs, 13);
  assert.equal(t.doiDispatchCost, 1820);
  assert.equal(t.totalDispatchCost, 10780);

  // Exact 4-Way Damage Totals
  assert.equal(t.factoryDoiDamageLoss, 5600);
  assert.equal(t.factorySweetsDamageLoss, 1120);
  assert.equal(t.factoryDamageLoss, 6720);
  assert.equal(t.shopSweetsDamageLoss, 448);
  assert.equal(t.shopDoiDamageLoss, 280);
  assert.equal(t.shopDamageLoss, 728);
  assert.equal(t.totalDamageLoss, 7448);

  // 4-Way Damage buckets
  assert.equal(rep.damageByBucket.length, 4);
  const bFactoryDoi = rep.damageByBucket.find(b => b.label === 'Factory Damage - Doi');
  const bFactorySw = rep.damageByBucket.find(b => b.label === 'Factory Damage - Sweets');
  const bShopSw = rep.damageByBucket.find(b => b.label === 'Shop Damage - Sweets');
  const bShopDoi = rep.damageByBucket.find(b => b.label === 'Shop Damage - Doi');
  assert.equal(bFactoryDoi.lossAmount, 5600);
  assert.equal(bFactoryDoi.qtySummary, '80 kg milk');
  assert.equal(bFactorySw.lossAmount, 1120);
  assert.equal(bShopSw.lossAmount, 448);
  assert.equal(bShopDoi.lossAmount, 280);

  // 6 Doi pot types present + exact 1 kg Doi row
  assert.equal(rep.doiByType.length, 6);
  const doi1kgRow = rep.doiByType.find(r => r.label === '1 kg Doi (১ কেজি দই)');
  assert.equal(doi1kgRow.potsMade, 10);
  assert.equal(doi1kgRow.dispatched, 10);
  assert.equal(doi1kgRow.shopDamaged, 2);

  // Sweets output breakdown (only Rosogolla in range, Sandesh from 2026-12-01 excluded)
  assert.equal(rep.sweetsByItem.length, 1);
  assert.equal(rep.sweetsByItem[0].label, 'Rosogolla (রসগোল্লা)');
  assert.equal(rep.sweetsByItem[0].madeKg, 50);
  assert.equal(rep.sweetsByItem[0].factoryDamagedKg, 5);
  assert.equal(rep.sweetsByItem[0].dispatchedKg, 40);
  assert.equal(rep.sweetsByItem[0].shopDamagedKg, 2);

  // Day-by-day rollup has exactly 2 days in range
  assert.equal(rep.byDay.length, 2);
  assert.equal(rep.byDay[0].date, '2026-12-05');
  assert.equal(rep.byDay[0].sweetMilkKg, 160);
  assert.equal(rep.byDay[0].factoryDamageLoss, 1120);
  assert.equal(rep.byDay[0].shopDamageLoss, 448);
  assert.equal(rep.byDay[1].date, '2026-12-06');
  assert.equal(rep.byDay[1].doiMilkKg, 160);
  assert.equal(rep.byDay[1].doiPotsMade, 40);
  assert.equal(rep.byDay[1].factoryDamageLoss, 5600);
  assert.equal(rep.byDay[1].shopDamageLoss, 280);

  // Detailed damage logs list all 4 in-range damage entries
  assert.equal(rep.damageLogs.length, 4);

  // Balance Sheet remains reconciled to 0.00
  const bs = mustOk(ctx.getBalanceSheetReport(token));
  assert.equal(bs.reconciliation.difference, 0);
  assert.equal(bs.reconciliation.balanced, true);
});
