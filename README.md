# Nobabi Sweets (`nobabisweets`)

Cloned from `shuvodelux-commits/SherERP-v1.2-Mohim` (`main` @ `3c0b438`) for the **Nobabi Sweets** production and retail accounting module (KISS workflow).

## KISS Production & Shop Flow
1. **Separate Milk Buying (কারখানার দুধ ক্রয়):**
   - **Sweets Milk (মিষ্টির দুধ):** Track bought kg (e.g., `4 Mon * 40 = 160 kg`), *Chhana* (ছানা) output kg, finished *Misti* / *Sandesh* (মিষ্টি / সন্দেশ) kg made, factory stock left, and dispatch kg sent to the shop.
   - **Doi Milk (দইয়ের দুধ):** Track bought kg, evening/night *Karigor* entry of pots filled by type (`2 kg Doi`, `1 kg Doi`, `Sara Doi`, `Bati Doi`, `Tok Doi`, `Shahi Doi`), factory stock left, and dispatch to the shop.
2. **Factory vs. Shop Separation (কারখানা বনাম দোকান):**
   - Items stay in **Factory** stock while being made.
   - **Factory Dispatch (ডিসপাস)** moves finished *Misti* and *Doi* into **Shop** stock so they become ready for sale (`POS` / `Sales`).
3. **ERP Rules Preserved:**
   - Users keep full freedom to edit, update, and delete records.
   - All tests must pass before merging PRs.
