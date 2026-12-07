# Nobabi Sweets ERP

Cloud-based Google Sheets + Google Apps Script ERP and POS system for Nobabi Sweets, built on the SherERP-v1.2-Mohim accounting engine with Node.js automated tests and a minimal pure-white + subtle rose-pink (`#be185d`) UI (`DESIGN.md`).

## Modules & Architecture

- **Separate Sweets & Doi Tracks (`production/SweetFactory.js`, `production/sweetFactory.html`):** Sweets production (`Mon x 40 = Kg` or `Kg` milk -> Chhana -> Misti / Sandesh `kg`) and Doi production (Evening / Night Karigor batch entry across all 6 Doi pot types).
- **Factory-to-Shop FIFO Dispatch:** Transfers factory stock into sellable `STOCK_LOTS` FIFO lots for POS (`posv2.html`), including automatic negative/oversold shop stock settlement and 0.00 Balance Sheet reconciliation.
- **4-Way Damage & Rework Engine (`DAMAGE_LOGS`):** Tracks Factory Raw Milk Failed (including full-batch damage when Doi does not set), Factory Finished Damage, Shop Sweets Damage, and Shop Doi Damage, supporting both `Write_Off` and `Rework` into a new Factory Sweet Batch plus quantity/resolution editing and reversals.
- **Gwala Dadon & Settlement Ledger (`production/GwalaDadon.js`, `GWALA_DADON`):** Tracks Cash / Bank / Mobile Banking advances, milk-bill settlement deductions + payouts against `SUPPLIERS.Current Due`, refunds, per-Gwala passbook balances, and edit/delete reversals.
- **Day Book, Dashboard & Reports (`DayBook.js`, `Dashboard.js`, `Reports.js`):** Wires factory and Dadon transactions into Day Book with bank/expense deduplication, adds daily factory KPIs to Dashboard, and adds a printable Sweet Factory & Damage report plus live `Factory Inventory` and `Gwala Dadon Advances` assets on the Balance Sheet.

## Deploy to Apps Script

1. Push `production/` to Script ID `1Ix2DsFz76qJYgqtX8lQVxvBOq5WM87jxdXVUWXHqegHigjD9PHuI-JcQ` (`.clasp.json` uses `"rootDir": "production"`):

```bash
npm install -g @google/clasp
clasp login
clasp push --force
```

2. Deploy the Apps Script project as a Web app (**Execute as: Me**, **Who has access: Anyone**).
3. Open the bound Google Sheet, reload, run **Nobabi Sweets ERP -> Setup / Repair System**, and run **Create First Administrator**.
4. Open the Web App, go to **Sweet Factory**, click **Seed Sweets & 6 Doi**, and verify **Reports -> Balance Sheet** shows **Balanced (0)**.

## Local Tests

```bash
node --test --test-reporter=spec tests/*.test.js
```
