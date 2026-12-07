import type { UserRole } from '@constructos/db';
import type { Principal } from './auth.types';

/**
 * Role-based access control: the catalogue of permissions.
 *
 * Every API route requires exactly one permission (see @Permission). A user's
 * permissions come from their role:
 *  - owner: everything, always (an organisation can never lock itself out);
 *  - client: the client portal only, fixed;
 *  - the other built-in roles: the defaults below, which an administrator may
 *    change for their organisation;
 *  - a custom role: exactly the permissions it was given.
 * The defaults reproduce the access each built-in role had before roles became
 * configurable (test/rbac.test.ts checks every route against that snapshot).
 */

const R: Record<string, UserRole> = { O: 'owner', A: 'admin', P: 'project_manager', F: 'finance', S: 'site_foreman', V: 'viewer', C: 'client' };
const roles = (s: string) => [...s].map((c) => R[c]!);

export interface PermissionDef {
  key: string;
  area: string;
  label: string;
  description: string;
  /** Built-in roles that hold it unless the organisation changes them. */
  defaults: UserRole[];
}

const def = (key: string, area: string, label: string, description: string, who: string): PermissionDef => ({ key, area, label, description, defaults: roles(who) });

export const PERMISSIONS: PermissionDef[] = [
  // ---------------------------------------------------------------- projects and site
  def('dashboard.view', 'Projects and site', 'See the dashboard and alerts', 'Alerts are still limited to the modules this role can see.', 'OAPFSV'),
  def('projects.view', 'Projects and site', 'See projects', 'The project list and project pages.', 'OAPFSV'),
  def('projects.manage', 'Projects and site', 'Create and edit projects', 'Set up projects, dates, contract values and retention.', 'OAP'),
  def('diary.view', 'Projects and site', 'Read site diaries', '', 'OAPFSV'),
  def('diary.write', 'Projects and site', 'Write site diaries', '', 'OAPS'),
  def('files.view', 'Projects and site', 'See and download documents', '', 'OAPFSV'),
  def('files.upload', 'Projects and site', 'Upload documents', '', 'OAPFS'),
  def('field.view', 'Projects and site', 'See RFIs and site instructions', '', 'OAPFSV'),
  def('field.edit', 'Projects and site', 'Raise and answer RFIs and site instructions', '', 'OAPS'),
  def('field.close', 'Projects and site', 'Close RFIs and site instructions', 'Closed queries can no longer be changed.', 'OAP'),

  // ---------------------------------------------------------------- project management
  def('pm.view', 'Project management', 'See tasks, milestones, risks and meetings', '', 'OAPFS'),
  def('pm.edit', 'Project management', 'Work tasks, risks and meetings', 'Others can only change tasks assigned to them or that they raised.', 'OAPFS'),
  def('pm.manage', 'Project management', 'Manage the plan', 'Change any task, delete tasks, manage milestones, close risks, set task budgets and cost codes.', 'OAP'),
  def('pm.earned_value', 'Project management', 'See earned value', 'Planned value, earned value and actual cost.', 'OAPF'),

  // ---------------------------------------------------------------- work management (sites, rates, approvals)
  def('pm.all_sites', 'Work management', 'See work on every site', 'Without this, people see only the sites they are allocated to.', 'OAPF'),
  def('pm.setup', 'Work management', 'Manage sites, units and site access', 'Sites, units, who works on which site, and unit roles.', 'OA'),
  def('pm.rates', 'Work management', 'Manage rate catalogues and work settings', 'Rates, factors and rules the pricing and labour calculations use.', 'OA'),
  def('pm.approval_setup', 'Work management', 'Set approval limits, stand-ins and signing PINs', '', 'OA'),
  def('jobs.view', 'Work management', 'See jobs, scope and pricing', 'Only on the sites the person works on, unless they see every site.', 'OAPFSV'),
  def('jobs.edit', 'Work management', 'Create jobs and capture scope', '', 'OAPS'),
  def('jobs.workflow', 'Work management', 'Move jobs through the workflow', 'Scope complete, estimate complete, sent to client, holds, service agreement.', 'OAP'),
  def('jobs.price', 'Work management', 'Price jobs', 'Generate and recalculate pricing versions.', 'OAP'),
  def('jobs.copy_scope', 'Work management', 'Copy scope between jobs', 'Before the estimate is approved.', 'OAP'),
  def('jobs.copy_after_approval', 'Work management', 'Copy scope onto approved jobs', '', 'OA'),
  def('jobs.delete', 'Work management', 'Delete jobs', 'Only jobs nothing depends on.', 'OA'),
  def('jobs.approve', 'Work management', 'Act as a financial approver', 'Also needs to be named on the site limits, or standing in.', 'OAF'),
  def('planning.view', 'Work management', 'See the work pack, SA/SNA, the PPM board and planning reports', '', 'OAPFS'),
  def('planning.edit', 'Work management', 'Plan the board and decide SA/SNA', 'Move and assign cards, record hindrances, agree or not agree work.', 'OAP'),
  def('planning.packs', 'Work management', 'Upload and commit work packs', '', 'OAP'),
  def('progress.record', 'Work management', 'Record progress', 'Percent complete and hours on activities.', 'OAPS'),
  def('actuals.view', 'Work management', 'See labour actuals and reconciliation', '', 'OAPFS'),
  def('actuals.edit', 'Work management', 'Capture labour actuals', 'Assign people to seats, type hours, populate from gate or time-and-attendance.', 'OAPS'),
  def('actuals.import', 'Work management', 'Upload gate times and time-and-attendance files', '', 'OAPFS'),
  def('equipment.manage', 'Work management', 'Manage the equipment register', '', 'OAPS'),
  def('workforce.view', 'Work management', 'See people and crews', '', 'OAPFS'),
  def('workforce.manage', 'Work management', 'Manage people and crews', '', 'OAPS'),
  def('invoicing.view', 'Work management', 'See invoicing, JCCs, transmittals and remittances', '', 'OAPF'),
  def('invoicing.edit', 'Work management', 'Fill JCCs and prepare transmittals', 'Fill and issue JCCs, mark jobs ready, build and send transmittals, record returns.', 'OAP'),
  def('invoicing.remittance', 'Work management', 'Load client remittances', 'Remitted values update PO totals and mark jobs paid.', 'OAF'),
  def('reports.view', 'Work management', 'See work reports', 'Earned value by status, admin throughput and total scope.', 'OAPF'),
  def('pos.view', 'Work management', 'See client purchase orders', '', 'OAPF'),
  def('pos.edit', 'Work management', 'Capture and match client purchase orders', '', 'OAPF'),
  def('pos.delete', 'Work management', 'Delete client purchase orders', '', 'OA'),

  // ---------------------------------------------------------------- commercial
  def('crm.view', 'Commercial', 'See clients and the tender pipeline', '', 'OAPF'),
  def('crm.edit', 'Commercial', 'Work clients and opportunities', 'Also leads, campaigns, contact roles and saved views.', 'OAPF'),
  def('crm.quotas', 'Commercial', 'Set sales quotas', 'Monthly targets the forecast measures people against.', 'OA'),
  def('crm.settings', 'Commercial', 'Manage lead assignment rules', 'Who new leads go to, by sector, province and source.', 'OA'),
  def('estimates.view', 'Commercial', 'See estimates', '', 'OAPFSV'),
  def('estimates.edit', 'Commercial', 'Create and edit estimates', '', 'OAPF'),
  def('estimates.review', 'Commercial', 'Send estimates to technical review', '', 'OAP'),
  def('estimates.approve', 'Commercial', 'Approve estimates for the client', 'Technical review to client approval.', 'OAF'),
  def('estimates.return', 'Commercial', 'Send estimates back a step', '', 'OAPF'),
  def('estimates.lock', 'Commercial', 'Lock baselines; reject or reopen estimates', 'Locking a baseline creates the project budget.', 'OA'),
  def('estimating.view', 'Commercial', 'See the rate library and takeoffs', '', 'OAPF'),
  def('estimating.edit', 'Commercial', 'Build rates and price takeoffs', '', 'OAPF'),
  def('estimating.settings', 'Commercial', 'Change labour rate, overhead, profit and regional loadings', '', 'OAP'),
  def('formulas.use', 'Commercial', 'Use the formula engine', '', 'OAPF'),

  // ---------------------------------------------------------------- project controls
  def('controls.view', 'Project controls', 'See budgets, costs, variations and valuations', '', 'OAPF'),
  def('controls.edit', 'Project controls', 'Book costs, raise variations and draft valuations', '', 'OAPF'),
  def('controls.approve', 'Project controls', 'Approve variations and certify valuations', '', 'OAF'),

  // ---------------------------------------------------------------- finance
  def('finance.view', 'Finance', 'See the ledger and financial reports', 'Trial balance, income statement, balance sheet, VAT, aged debtors and creditors.', 'OAF'),
  def('finance.post', 'Finance', 'Post journals and manage accounts', '', 'OAF'),
  def('finance.banking', 'Finance', 'Import and reconcile bank statements', '', 'OAF'),
  def('finance.payments', 'Finance', 'Record payments', '', 'OAF'),
  def('finance.settings', 'Finance', 'Set up the books and lock periods', 'Only an owner can unlock a closed period.', 'OAF'),
  def('receivables.view', 'Finance', 'See customers and invoices', '', 'OAF'),
  def('receivables.edit', 'Finance', 'Invoice customers', '', 'OAF'),
  def('payables.view', 'Finance', 'See suppliers and supplier invoices', '', 'OAPF'),
  def('payables.edit', 'Finance', 'Capture supplier invoices', '', 'OAPF'),
  def('payables.approve', 'Finance', 'Approve or void supplier invoices', '', 'OAF'),
  def('analytics.view', 'Finance', 'See analytics and trends', '', 'OAPF'),
  def('analytics.cashflow', 'Finance', 'See the cash-flow forecast', '', 'OAF'),
  def('audit.view', 'Finance', 'See the audit trail', '', 'OAF'),
  def('audit.verify', 'Finance', 'Verify the audit chain', '', 'OA'),

  // ---------------------------------------------------------------- procurement and stores
  def('procurement.view', 'Procurement and stores', 'See purchase orders', '', 'OAPFS'),
  def('procurement.order', 'Procurement and stores', 'Raise and receive purchase orders', '', 'OAPFS'),
  def('procurement.close', 'Procurement and stores', 'Close or cancel orders; reopen others’ orders', '', 'OAPF'),
  def('procurement.suppliers', 'Procurement and stores', 'Manage suppliers and match invoices', '', 'OAPF'),
  def('procurement.rfqs', 'Procurement and stores', 'Run requests for quotation', '', 'OAPF'),
  def('procurement.settings', 'Procurement and stores', 'Change approval limits and price tolerance', '', 'OA'),
  def('subcontracts.view', 'Procurement and stores', 'See subcontracts', '', 'OAPF'),
  def('subcontracts.edit', 'Procurement and stores', 'Manage subcontracts and their certificates', '', 'OAPF'),
  def('subcontracts.certify', 'Procurement and stores', 'Certify subcontractor payments; close subcontracts', '', 'OAF'),
  def('inventory.view', 'Procurement and stores', 'See stores and stock', '', 'OAPFS'),
  def('inventory.move', 'Procurement and stores', 'Issue, return and transfer stock', '', 'OAPFS'),
  def('inventory.manage', 'Procurement and stores', 'Manage items and stores; count stock', '', 'OAPF'),
  def('inventory.opening', 'Procurement and stores', 'Load opening stock', '', 'OAF'),

  // ---------------------------------------------------------------- fleet
  def('plant.view', 'Fleet and equipment', 'See plant and work orders', '', 'OAPFS'),
  def('plant.operate', 'Fleet and equipment', 'Move plant, record readings and usage, run work orders', '', 'OAPS'),
  def('plant.manage', 'Fleet and equipment', 'Add plant and maintenance plans', '', 'OAP'),
  def('plant.dispose', 'Fleet and equipment', 'Dispose of plant', '', 'OA'),

  // ---------------------------------------------------------------- HSE
  def('hse.view', 'HSE and quality', 'See incidents, inspections and NCRs', '', 'OAPFSV'),
  def('hse.transition', 'HSE and quality', 'Move incidents and NCRs through their steps', 'Investigating and closing still need the permissions below.', 'OAPFSV'),
  def('hse.report', 'HSE and quality', 'Report incidents; record talks, inspections and NCRs', 'Also needed to start an investigation.', 'OAPFS'),
  def('hse.signoff', 'HSE and quality', 'Close investigations and NCRs; mark incidents reported', '', 'OAP'),
  def('hse.settings', 'HSE and quality', 'Change HSE settings', '', 'OA'),

  // ---------------------------------------------------------------- people and payroll
  def('people.view', 'People and payroll', 'See employees, leave and timesheets', 'Pay rates are hidden without “See payroll”.', 'OAPFS'),
  def('people.capture', 'People and payroll', 'Capture time and request leave', '', 'OAPFS'),
  def('people.approve', 'People and payroll', 'Approve leave and timesheets', '', 'OAP'),
  def('people.certs', 'People and payroll', 'Manage employee certificates', '', 'OAPF'),
  def('payroll.view', 'People and payroll', 'See payroll', 'Pay rates, pay runs, EMP201 and year-end.', 'OAF'),
  def('payroll.employees', 'People and payroll', 'Add, change and terminate employees', '', 'OAF'),
  def('payroll.run', 'People and payroll', 'Run and finalise payroll', '', 'OAF'),
  def('payroll.settings', 'People and payroll', 'Change payroll settings', '', 'OA'),

  // ---------------------------------------------------------------- client portal
  def('portal.view', 'Client portal', 'Open the client portal', 'Clients see only projects shared with them.', 'OAPC'),
  def('portal.manage', 'Client portal', 'Share projects with clients; request sign-off', '', 'OAP'),
  def('portal.signoff', 'Client portal', 'Sign off milestones (clients only)', '', 'C'),

  // ---------------------------------------------------------------- administration
  def('users.manage', 'Administration', 'Invite people and manage their access', 'Only an owner can manage owners.', 'OA'),
  def('roles.manage', 'Administration', 'Manage roles and permissions', '', 'OA'),
  def('config.manage', 'Administration', 'Change the organisation’s configuration', '', 'OA'),
];

export type PermissionKey = string;
export const PERMISSION_KEYS = new Set(PERMISSIONS.map((p) => p.key));
/** Any signed-in user, client accounts included (who am I, keep me signed in). */
export const ANY_USER = '*';

/** Built-in roles an organisation may re-configure; owner and client are fixed. */
export const CONFIGURABLE_SYSTEM_ROLES: UserRole[] = ['admin', 'project_manager', 'finance', 'site_foreman', 'viewer'];
/** Permissions only a client account can hold; staff roles never get them. */
export const CLIENT_ONLY = new Set(['portal.signoff']);
const CLIENT_PERMISSIONS = ['portal.view', 'portal.signoff'];

export function defaultPermissions(role: UserRole): string[] {
  if (role === 'owner') return PERMISSIONS.map((p) => p.key).filter((k) => !CLIENT_ONLY.has(k));
  if (role === 'client') return CLIENT_PERMISSIONS;
  return PERMISSIONS.filter((p) => p.defaults.includes(role)).map((p) => p.key);
}

/** Keep only real, staff-assignable permissions. */
export const cleanPermissions = (keys: string[]) => [...new Set(keys)].filter((k) => PERMISSION_KEYS.has(k) && !CLIENT_ONLY.has(k)).sort();

/** Does this signed-in user hold the permission? (Set on the principal by the access guard.) */
export function can(p: Principal, key: string) {
  return p.permissions?.has(key) ?? false;
}
