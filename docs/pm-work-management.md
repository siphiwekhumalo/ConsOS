# Project Management: work management (scope → price → plan → execute → invoice)

## Build status (2026-11-17)

| Area | Built | Where |
|---|---|---|
| Platform | sites/units/complexity, site allocation, unit roles, two-tier approval limits (fail closed), stand-ins, signing PINs, rate catalogues (draft → live → retired, CSV import), work settings, mode switch, public holidays, maintenance tasks | migrations 0018–0019, `pm/work/setup.controller.ts`, web `pages/pm/work/Setup.tsx` |
| Scoping & pricing | jobs and header rules, 34-status lifecycle with one orchestrator and DB-written history, scaffolds/labour/insulation/coatings with computed measures and manhours, generic pricing engine, immutable versions with diffs, financial/invoice/PO-cancellation approvals with separation of duties and stand-ins, optional 4-step scope approval with PINs, client POs with auto-match and cancellation, copy/clear scope | 0020, `pricing.ts`, `scope-calc.ts`, `lifecycle.ts`, `jobs.*`, `scope.controller.ts` |
| Planning | activities per scope item and phase, SA/SNA (pack line decisions write the phase agreement), work-pack import through column mappings with diff and 20 finding rules, commit writes client windows, PPM board with crew capacity, hindrances, people and crews, planning report | 0021, `planning*.ts`, `activities.ts` |
| Execution | labour actuals per seat, rate calendar, gate import and pairing, time-and-attendance import, populate (typed hours protected), reconciliation and double-count, timesheet CSV, progress and status rollup, equipment register | 0022, `labour.ts`, `execution.controller.ts` |
| Invoicing & reports | actuals approval, invoice priced from actuals, invoice approval, JCC claim (capped, stranded value) and issue, transmittals with returns routing, service entry, remittance settling POs, earned value by status, admin KPI, total scope, in-app notifications | 0023, `invoicing*.ts` |

Not built, or simplified for now:
- **Documents:** no PDF documents (quote/invoice PDF, filled client JCC PDF, scope pack, pink slip). CSV and on-screen views only.
- **Notifications:** no email notifications and no 24 h reminder or 48 h escalation (in-app only).
- **Platform:** no impersonation, API keys, tours, manuals or maps.
- **Planning:** no Gantt view on the board, no planner-workbook import, no operational tracker.
- **Scope capture:** no insulation or coating reference tables (area per metre and coats are typed), and no labour hours timeline or autosaved drafts.
- **Scope change after the fact:** reduced to the JCC's stranded value; there is no Required/Raised/Covered tracker.
- **Payment splits:** revenue split to the client's project codes is not built; it is client-specific.
- **Work-pack review:** the API can set a job by hand, but the UI has no control for it yet.

The PM module runs industrial maintenance and project work. A **job** is a unit of client work: a work order or a job control entry. It is scoped, priced, approved, matched to a client PO, agreed (SA/SNA), planned onto a board, executed and invoiced.

Everything here is generic. There are no client- or ERP-specific names. Client systems (time and attendance, gate access, planning exports, rate catalogues) come in through **import mappings**. Rules and factors are **per-organisation settings**, with defaults listed below.

## Access: three separate axes
| Axis | Question | Where |
|---|---|---|
| Capability | What may this person do? | permissions (`pm.*` keys in `apps/api-core/src/auth/permissions.ts`) |
| Site scope | Which sites' jobs do they see? | `pm_user_sites`. Holders of `pm.all_sites` see every site. Otherwise only allocated sites. No allocation means nothing, not everything. |
| Accountability | Who signs this record? | `pm_unit_roles` (supervisor, requestor, planner, budget_owner per unit); `pm_site_approval_limits` (two tiers, Rand); `pm_approval_delegations` (dated stand-ins) |

Sign-off PIN: approvers sign approval steps with a 5-digit PIN. The PIN is stored salted and hashed and only an administrator sets it. After 5 wrong attempts, signing requires an override reason, and the step records `verification_ok = false`.

## Organisation
- **Site** belongs to a client (`customers`). It has an optional map position and a `time_system` (manual | gate | import), which picks the default "populate hours" source.
- **Unit** belongs to a site. It has a number, group labels and a **complexity class**. Classes and their manhour uplift are settings, defaulting to A 0, A+ .1, B .2, C .3, D .4, E .5, E+ .6.
- **Approval limits** per site:
  - below tier 1: no approval;
  - tier 1 to tier 2: the tier-1 approver signs;
  - tier 2 and above: both sign.
  - Tier 2 must be above tier 1, and the two approvers must be different people.
  - A site without limits requires approval for **every** priced job. This fails closed (ScopeFlow failed open).

## Mode switch
Scoping / Planning / Execution / Invoicing. It is a **per-user navigation and theme preference**: it picks which PM sections the sidebar shows and the accent colour. It never changes permissions or rules. Switching mode keeps the record you are on open.

Accents: scoping #9e1981, planning #0069b4, execution #e63719, invoicing #13a538.

## Execution (phase 4)
- **People**: workers, separate from users. Fields: employee no., national ID (checksum-validated for South African IDs), badge no. (gate key), site, trade. Unique on (national ID, site).
- **Crews**: per site, optionally per unit, with a lead and members. A person has one active membership, and a lead leads one crew.
- **Crew capacity**: 8 h/day by default (setting). A job's load is max(planned, used) spread evenly over its working days. A board move that overloads a crew is refused, with the number of days needed.
- **Labour actuals**: one row per person, day and slot, with NT/OT/DT. NT + OT + DT ≤ 24. The hours source is manual, gate or import. A typed value is never overwritten by gate or import unless forced.
- **Rate calendar** (setting, per organisation):
  - NT cutoff 8.5 h Mon–Thu and 6 h Fri, with the excess going to OT;
  - Saturday all OT; Sunday and public holidays all DT.
- **Gate events**: a canonical access event (badge, date, time, in/out, terminal). Each entry is paired with the next exit and attributed to the entry's date, which handles night shifts. Worked hours = raw minus a 1 h lunch if raw is over 6 h, rounded down to 0.25 h (setting).
- **Reconciliation**:
  - per slot and day: estimated = planned hours × headcount, compared with actual;
  - flags: absent, under, over, ok;
  - a double-count flag when a person is billed on two slots on the same day.
- **Progress**: append-only % snapshots per activity, with hours since the last snapshot.
  - Phase progress is weighted by budget manhours. ScopeFlow used an unweighted mean.
  - Earned value: EV = Σ budget_mh × %; CPI = EV / actual_mh.
- **Status rollup**:
  - any % > 0 → in execution; all ≥ 100 → execution complete;
  - progress dominates agreement;
  - an agreement cannot be set back to SNA once progress is recorded.
- **Hindrances**: dated delays per activity, with a reason code from a per-organisation lookup.
