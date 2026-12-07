# ScopeFlow feature map (reference checklist)

This is the source checklist the ConsOS PM work-management build follows. ConsOS ports these features **generically**:
- no client, ERP or plant names;
- client systems connect through import mappings;
- rules and factors are settings for each organisation.

The design is in [../pm-work-management.md](../pm-work-management.md). Sections 1–11 below are the end-to-end feature list as supplied on 2026-11-17.

1. **Platform, access and navigation**
   - Invite-only accounts.
   - Roles: tiers plus add-ons.
   - Three access axes: role = what you can do, site allocation = what you see, unit roles plus approval limits = who signs.
   - Impersonation with a banner, plus a log.
   - "My signature".
   - Companies, sites (map coordinates) and units (groups, complexity, planner group), with a unit bulk upload.
   - A site selector on every page.
   - Unit role assignment: supervisor, client requestor, planner, budget owner.
   - Site approval limits and a site management fee.
   - Mode switch: scoping, planning, execution, invoicing. Each mode has its own menu, accent, help and tours, and you keep the record you're on.
   - Operations hub with "Needs your attention".
   - Global search by job, PO, work order or WO_Op.
   - "Lost" triage for records with no unit.
   - Live editing, autosaved drafts, a document toolbar, standard list exports, history, and help (tours, manuals, videos).
2. **Reference data and the rate catalogue**
   - Bulk uploads (template → upload → check → commit) for units, people, PR numbers and trade specs.
   - The rate catalogue, with replace-on-upload.
   - Insulation and coatings tables.
   - Rate specs.
3. **Scoping**
   - Scoping dashboard: cards per status, ageing targets of 1 day for P0–P2 and 6 days for P3.
   - Job header:
     - fields: number, WO/op, work type (maintenance/shutdown), priority 1–3, unit, functional location, PR, scope type;
     - flags: SMOP, OT, standby;
     - rules: a shutdown is P3 with no SMOP or OT, and only one of shutdown, P1/2, OT and SMOP may be set;
     - status is Draft until the header is complete, then Created.
   - Job list with a next-action column.
   - Job dashboard: timeline, scope, print, map, pink slip, copy and clear scope, pricing summary, scope pack, PO link, workflow buttons, on hold, status picker.
   - Copy scope (add or replace, same site).
   - Delete is refused while anything depends on the job, and names what blocks it.
   - Scope pack: merged PDF or ZIP.
   - Scaffolding register: types, dimensions, flags, invoice type, linked scaffolds, templates, Excel upload, design costs, and computed volume/area/tons/hire days/manhours/dismantle priority.
   - Insulation wizard: headers, piping grid, equipment shapes, sketches.
   - Coatings wizard: cleaning types, paint system, application, piping/structural/vessel quantities, clean and coat manhours.
   - Labour wizard: headers, trade × shift × qty × daily hours, NT/OT/DT/additional OT/night allowance/standby, public holidays.
   - Scope snapshots per pricing version, with diffs.
   - Maps.
   - Total Scope report and Qty Report.
4. **Pricing and approvals**
   - The engine runs on entering Estimate In Progress and on Confirm Actuals, plus Recalculate.
   - Scaffolding, insulation, coatings and labour lines, plus the management fee.
   - Rates come from the catalogue.
   - Pricing summary: versions, quote vs invoice, admin edit (which cancels an open approval), stale warnings.
   - Quote and invoice documents.
   - Optional scope approval in four steps, with a signature pad and PIN.
   - Financial, invoice and PO-cancellation approvals:
     - tiers from site limits;
     - an estimate drop of more than R2 000, or an invoice more than R2 000 below the PO;
     - separation of duties;
     - per-job delegation;
     - a 24 h reminder and 48 h escalation;
     - standing cover delegations.
5. **POs and lifecycle**
   - PO CRUD and auto-match to a job; unmatched-PO review.
   - Cancellation, or a value of 0, raises a two-signature approval.
   - PO dashboard: end-date alert, SA/SNA, progress buttons, handover docs, labour recon, pink slip.
   - Status picker.
   - 34-status lifecycle, with an orchestrator for reasons, guards, on-enter hooks and history.
6. **Planning**
   - Work pack upload: T0–T6 weeks, PO propagation, job matching.
   - One-page review with New/Changed/Deleted/Unchanged/All tabs, editable cells, per-row and bulk SA/SNA, and 21 rule findings shown as warnings.
   - Commit writes the client date windows.
   - Operational tracker.
   - Planning reports: crews per day and material demand.
   - PPM board:
     - views: week, status, Gantt;
     - filters, plus load against crew capacity;
     - drag, undo, cards, drawer, hindrances, history;
     - the 8 h crew rule;
     - exports.
   - Activities generated from scope and placed on the early start.
   - Service agreed (SA/SNA) per job and phase.
7. **Execution**
   - Progress per activity, rolling up to the job.
   - Labour actuals: seats, gate/import clocks next to NT/OT/DT, an hours timeline, rate rules, populate from gate or import, cross-check, timesheet.
   - Gate times: upload → verify → commit; each entry paired with the next exit.
   - People, with bulk upload.
   - Crews.
   - Equipment register.
8. **Handover and actuals**
   - Handover evidence (accept/reject).
   - Handover register: as-built scaffolding with HO numbers.
   - Actuals validation for insulation and coatings.
   - Pink slip capture, with a reprice.
9. **Invoicing**
   - Invoicing dashboard: cards per status, a stranded alarm, a scope-change worklist.
   - PO invoicing dashboard.
   - Invoice pack.
   - Fill JCC: upload the client PDF, identity check, delivered qty/value capped, signed PDF, accept/reject.
   - Scope change after the fact: Required → Raised → Covered, or NotSC.
   - Transmittals: outgoing categories, draft → finalise, register PDF.
   - Returns: classification routes the job.
   - Service entry queue.
   - Remittance: settle the PO, then mark Paid.
   - Payment splits.
10. **Reports, API, email and operations**
    - Earned value: value per status between two dates.
    - Admin KPI.
    - REST API with keys: job, unit and PO, SA/SNA bulk, progress bulk, JCC ingest, handover sync.
    - Emails.
    - Background worker.
    - Management commands.
11. **On a later branch (not yet in main)**
    - Crew section leaders and supervisor bands.
    - Deviations report.
    - Site timesheet template.
    - The transmittal value dropdown.
