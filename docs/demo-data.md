# Demo company

`scripts/demo/seed.cjs` builds a fictional insulation and access contractor,
"Ubuntu Thermal & Access (demo)", with about a year of activity in every module.
Everything except the company and its users is created **through the API as those
users**, so approval limits, stage machines, the three-way match, period locks,
payroll rules and the audit trail all apply exactly as they would for real work.

All names, ID numbers, companies and figures are invented.

## Run it

1. Start the stack with the current code:

   ```sh
   pnpm db:up
   docker compose --profile app up -d --build
   ```

2. Seed (the API defaults to `http://localhost:3000`):

   ```sh
   DATABASE_URL_OWNER=postgres://constructos_owner:owner_local_dev@localhost:5434/constructos pnpm demo:seed
   ```

   In PowerShell:

   ```powershell
   $env:DATABASE_URL_OWNER = 'postgres://constructos_owner:owner_local_dev@localhost:5434/constructos'
   pnpm demo:seed
   ```

   `-- --slug=demo-pm` (letters, digits and hyphens) creates another copy under a different organisation ID (default `demo`).
   Set `CONSTRUCTOS_API` to seed a different API.

3. Sign in at http://localhost:8070 with organisation ID `demo` and one of the
   printed users. The password is random and printed **once**; reset it under
   Users & access if you lose it.

Never run this against production: it creates a real organisation with users.

## What you get

| Module | Content |
| --- | --- |
| Users | Owner, finance, two project managers, a site foreman and a viewer |
| CRM & tenders | 5 clients with contacts, 3 won tenders, open pipeline at several stages, activities and follow-ups |
| Project management | Milestones per project (two signed off, one late, several at risk), about 30 tasks across the Kanban board with assignees, estimates, checklists, dependencies and comments, a risk and issue register, and meetings whose actions became tasks |
| Estimates & baselines | 3 estimates priced and baseline-locked, one with an accepted variance |
| Project controls | Cost codes from each baseline, variations, valuations (some certified), CVR with realistic margins |
| Procurement | 7 suppliers with B-BBEE levels (one expired), POs within and above PM limits, an RFQ awarded to a non-cheapest quote with a reason, a subcontract with payment certificates and retention |
| Stores | Central yard and site stores, stock bought on POs and received into stores, transfers, issues to projects, returns, a stocktake with a shortage, items below reorder level |
| Finance | Chart of accounts, opening balances, customer and supplier invoices, receipts and payments, a bank statement import with auto-match and a few unmatched lines, VAT |
| Plant | 6 assets on site with usage booked to projects, maintenance plans (one overdue), a breakdown work order, an expired licence and an expiring load test |
| HSE & quality | Site diaries, toolbox talks, incidents including a lost-time injury, inspections, an open NCR and overdue corrective action |
| HR & payroll | 12 employees with tickets, timesheets, leave, and finalised pay runs for January and February 2026 |

The stores ledger agrees with the inventory account, and the trial balance balances;
the script checks the trial balance before it finishes.
