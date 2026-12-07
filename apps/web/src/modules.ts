import {
  Award,
  BarChart3,
  Flame,
  Megaphone,
  Route,
  BookOpen,
  Bot,
  BriefcaseBusiness,
  Building2,
  Calculator,
  CalendarDays,
  ChartNoAxesCombined,
  ClipboardCheck,
  ClipboardList,
  Clock,
  FileCheck2,
  FileInput,
  FileOutput,
  FileQuestion,
  FileSearch,
  Ruler,
  FileWarning,
  FolderKanban,
  Flag,
  FunctionSquare,
  GanttChart,
  HardHat,
  KanbanSquare,
  LayoutDashboard,
  ListTodo,
  Landmark,
  ListChecks,
  MessageSquareQuote,
  NotebookPen,
  Phone,
  Scale,
  ScrollText,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ShoppingCart,
  Target,
  Truck,
  Users,
  Wallet,
  Warehouse,
  Wrench,
  Eye,
  UserCog,
  type LucideIcon,
  Gauge,
} from 'lucide-react';
import type { ModuleId, Role } from './api';
import type { WorkMode } from './lib/workMode';

/** One page or aspect of a module: `${item.path}/${id}`, or the module dashboard when id is ''. */
export interface NavSection {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Narrower than the module's roles, when only some users may open this section. */
  roles?: Role[];
  /** A page that lives elsewhere (Administration groups /audit and /settings/users). */
  path?: string;
  /** Project Management: the modes this page belongs to (none = every mode). */
  modes?: WorkMode[];
  /** Shown only to people holding this permission (when /me lists permissions). */
  permission?: string;
}

export interface NavItem {
  path: string;
  label: string;
  icon: LucideIcon;
  /** null = core feature available to every tenant. */
  module: ModuleId | null;
  /** Module number in the commercial catalogue. */
  moduleNo?: number;
  roles?: Role[];
  /** Backed by a real service today; otherwise a design preview with sample data. */
  live: boolean;
  description: string;
  /** The module's pages, shown as an accordion in the sidebar. The first is its dashboard. */
  sections?: NavSection[];
}

export interface NavGroup {
  label: string | null;
  items: NavItem[];
}

const COMMERCIAL: Role[] = ['owner', 'admin', 'project_manager', 'finance'];
const LEDGER: Role[] = ['owner', 'admin', 'finance'];
const ADMINS: Role[] = ['owner', 'admin'];
const MANAGERS: Role[] = ['owner', 'admin', 'project_manager'];
const overview: NavSection = { id: '', label: 'Overview', icon: LayoutDashboard };

/**
 * Navigation registry. The sidebar shows only items whose module is active for
 * the tenant (from /me) and whose roles include the user. This is a UX
 * convenience: every service independently enforces modules and roles.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: null,
    items: [
      { path: '/', label: 'Dashboard', icon: LayoutDashboard, module: null, live: true, description: 'Portfolio overview' },
      { path: '/analytics', label: 'Analytics', icon: ChartNoAxesCombined, module: null, live: true, description: 'Trends, cash forecast and the action centre' },
      { path: '/projects', label: 'Projects', icon: FolderKanban, module: null, live: true, description: 'All contracts and sites' },
    ],
  },
  {
    label: 'Delivery',
    items: [
      {
        path: '/pm', label: 'Project Management', icon: KanbanSquare, module: 'mod_commercial', moduleNo: 0, roles: [...COMMERCIAL, 'site_foreman'], live: true, description: 'Projects and client work: scope, price, plan, execute and invoice',
        sections: [
          overview,
          { id: 'board', label: 'Board', icon: KanbanSquare, modes: ['projects'] },
          { id: 'tasks', label: 'Tasks', icon: ListTodo, modes: ['projects'] },
          { id: 'schedule', label: 'Schedule', icon: GanttChart, modes: ['projects'] },
          { id: 'milestones', label: 'Milestones', icon: Flag, modes: ['projects'] },
          { id: 'risks', label: 'Risks & issues', icon: ShieldAlert, modes: ['projects'] },
          { id: 'meetings', label: 'Meetings', icon: CalendarDays, modes: ['projects'] },
          { id: 'workload', label: 'Workload', icon: Users, modes: ['projects'] },
          { id: 'earned-value', label: 'Earned value', icon: Gauge, roles: COMMERCIAL, modes: ['projects'] },
          { id: 'estimates', label: 'Estimates & baselines', icon: Calculator, roles: COMMERCIAL, modes: ['projects'] },
          { id: 'jobs', label: 'Jobs', icon: ClipboardList, modes: ['scoping', 'planning', 'execution', 'invoicing'], permission: 'jobs.view' },
          { id: 'approvals', label: 'My approvals', icon: ListChecks, modes: ['scoping', 'invoicing'], permission: 'jobs.view' },
          { id: 'client-pos', label: 'Client POs', icon: FileInput, modes: ['scoping', 'planning', 'invoicing'], permission: 'pos.view' },
          { id: 'workpack', label: 'Work pack & SA/SNA', icon: FileSearch, modes: ['planning'], permission: 'planning.view' },
          { id: 'ppm', label: 'PPM board', icon: GanttChart, modes: ['planning', 'execution'], permission: 'planning.view' },
          { id: 'crews', label: 'People & crews', icon: Users, modes: ['planning', 'execution'], permission: 'workforce.view' },
          { id: 'planning-report', label: 'Planning report', icon: BarChart3, modes: ['planning'], permission: 'planning.view' },
          { id: 'time-imports', label: 'Gate times & equipment', icon: Clock, modes: ['execution'], permission: 'actuals.view' },
          { id: 'transmittals', label: 'Transmittals', icon: FileOutput, modes: ['invoicing'], permission: 'invoicing.view' },
          { id: 'remittance', label: 'Remittances', icon: Wallet, modes: ['invoicing'], permission: 'invoicing.view' },
          { id: 'work-reports', label: 'Work reports', icon: ChartNoAxesCombined, modes: ['scoping', 'planning', 'execution', 'invoicing'], permission: 'reports.view' },
          { id: 'setup', label: 'Sites, rates & approvals', icon: Settings },
        ],
      },
    ],
  },
  {
    label: 'Operations',
    items: [
      {
        path: '/field', label: 'Field Operations', icon: ClipboardList, module: 'mod_field', moduleNo: 6, live: true, description: 'Site diaries, RFIs and site instructions',
        sections: [overview, { id: 'diaries', label: 'Site diaries', icon: NotebookPen }, { id: 'rfis', label: 'RFIs & instructions', icon: MessageSquareQuote }],
      },
      {
        path: '/hse', label: 'HSE & Quality', icon: HardHat, module: 'mod_hse', moduleNo: 8, live: true, description: 'Incidents, inspections, NCRs and corrective actions',
        sections: [
          overview,
          { id: 'incidents', label: 'Incidents', icon: ShieldAlert },
          { id: 'inspections', label: 'Inspections', icon: ClipboardCheck },
          { id: 'ncrs', label: 'Non-conformances', icon: FileWarning },
          { id: 'actions', label: 'Corrective actions', icon: ListChecks },
          { id: 'talks', label: 'Toolbox talks', icon: Users },
        ],
      },
      {
        path: '/fleet', label: 'Fleet & Equipment', icon: Truck, module: 'mod_fleet', moduleNo: 7, roles: ['owner', 'admin', 'project_manager', 'site_foreman', 'finance'], live: true, description: 'Plant register, usage charging and maintenance',
        sections: [overview, { id: 'register', label: 'Plant register', icon: Truck }, { id: 'work-orders', label: 'Work orders', icon: Wrench }],
      },
    ],
  },
  {
    label: 'Commercial',
    items: [
      {
        path: '/crm', label: 'CRM & Bids', icon: BriefcaseBusiness, module: 'mod_crm', moduleNo: 2, roles: COMMERCIAL, live: true, description: 'Leads, accounts, tender pipeline, campaigns and forecast',
        sections: [
          overview,
          { id: 'leads', label: 'Leads', icon: Flame },
          { id: 'pipeline', label: 'Tender pipeline', icon: Target },
          { id: 'clients', label: 'Accounts', icon: Building2 },
          { id: 'tasks', label: 'Tasks', icon: ListTodo },
          { id: 'campaigns', label: 'Campaigns', icon: Megaphone },
          { id: 'forecast', label: 'Forecast', icon: ChartNoAxesCombined },
          { id: 'reports', label: 'Sales reports', icon: BarChart3 },
          { id: 'activities', label: 'Activity log', icon: Phone },
          { id: 'closed', label: 'Won and lost', icon: Award },
          { id: 'routing', label: 'Lead routing', icon: Route, permission: 'crm.edit' },
        ],
      },
      {
        path: '/estimating', label: 'Estimating', icon: Calculator, module: 'mod_estimating', moduleNo: 4, roles: COMMERCIAL, live: true, description: 'Unit-rate library, build-ups and takeoffs',
        sections: [{ id: '', label: 'Rate library', icon: Calculator }, { id: 'takeoffs', label: 'Takeoffs', icon: Ruler }, { id: 'settings', label: 'Labour, overhead & regions', icon: Settings, roles: MANAGERS }],
      },
      {
        path: '/finance', label: 'Finance & CVR', icon: Landmark, module: 'mod_finance', moduleNo: 3, roles: COMMERCIAL, live: true, description: 'Cost-value reconciliation, valuations and rules',
        sections: [
          overview,
          { id: 'cvr', label: 'Portfolio CVR', icon: Scale },
          { id: 'payables', label: 'Payables', icon: FileInput },
          { id: 'receivables', label: 'Receivables', icon: FileOutput, roles: LEDGER },
          { id: 'banking', label: 'Banking', icon: Landmark, roles: LEDGER },
          { id: 'ledger', label: 'General ledger', icon: BookOpen, roles: LEDGER },
          { id: 'reports', label: 'Reports', icon: BarChart3, roles: LEDGER },
          { id: 'rules', label: 'Rules engine', icon: FunctionSquare },
        ],
      },
      {
        path: '/procurement', label: 'Procurement', icon: ShoppingCart, module: 'mod_procurement', moduleNo: 5, roles: [...COMMERCIAL, 'site_foreman'], live: true, description: 'Orders, quotes, deliveries, stores, subcontracts and B-BBEE spend',
        sections: [
          overview,
          { id: 'orders', label: 'Purchase orders', icon: ShoppingCart },
          { id: 'stores', label: 'Stores', icon: Warehouse },
          { id: 'rfqs', label: 'Quotes (RFQs)', icon: FileQuestion, roles: COMMERCIAL },
          { id: 'subcontracts', label: 'Subcontracts', icon: HardHat, roles: COMMERCIAL },
          { id: 'suppliers', label: 'Suppliers', icon: Building2, roles: COMMERCIAL },
          { id: 'bbbee', label: 'B-BBEE spend', icon: Award, roles: COMMERCIAL },
          { id: 'settings', label: 'Approval limits', icon: Settings, roles: ADMINS },
        ],
      },
    ],
  },
  {
    label: 'People',
    items: [
      {
        path: '/payroll', label: 'HR & Payroll', icon: Users, module: 'mod_payroll', moduleNo: 1, roles: ['owner', 'admin', 'finance', 'project_manager', 'site_foreman'], live: true, description: 'Employees, timesheets, leave and SARS payroll',
        sections: [
          overview,
          { id: 'employees', label: 'Employees', icon: Users },
          { id: 'time', label: 'Timesheets', icon: Clock },
          { id: 'leave', label: 'Leave', icon: CalendarDays },
          { id: 'runs', label: 'Pay runs', icon: Wallet, roles: LEDGER },
          { id: 'year-end', label: 'Tax year-end', icon: FileCheck2, roles: LEDGER },
          { id: 'settings', label: 'Settings', icon: Settings, roles: ADMINS },
        ],
      },
    ],
  },
  {
    label: 'Intelligence & governance',
    items: [
      {
        path: '/agent', label: 'AI Operations Agent', icon: Bot, module: 'mod_ai', moduleNo: 10, roles: COMMERCIAL, live: true, description: 'Document intelligence and risk audits',
        sections: [overview, { id: 'risk-reviews', label: 'Diary risk reviews', icon: ShieldCheck }, { id: 'boq', label: 'BOQ extraction', icon: FileSearch }],
      },
      {
        path: '/portal', label: 'Client Portal', icon: Eye, module: 'mod_portal', moduleNo: 9, roles: [...MANAGERS, 'client'], live: true, description: 'What clients see: progress, programme, safety and sign-offs',
        sections: [{ id: '', label: 'Projects', icon: Eye }, { id: 'access', label: 'Client access', icon: UserCog, roles: MANAGERS }],
      },
      {
        path: '/admin', label: 'Administration', icon: Settings, module: null, roles: LEDGER, live: true, description: 'Audit trail, users and access',
        sections: [
          { id: 'audit', label: 'Audit trail', icon: ScrollText, path: '/audit' },
          { id: 'users', label: 'Users & access', icon: UserCog, path: '/settings/users', roles: ADMINS },
          { id: 'roles', label: 'Roles & permissions', icon: ShieldCheck, path: '/settings/roles', roles: ADMINS, permission: 'roles.manage' },
        ],
      },
    ],
  },
];

export const ALL_NAV = NAV_GROUPS.flatMap((g) => g.items);

/** May this person open the section? Roles, and the permission when /me lists permissions. */
export const sectionAllowed = (s: NavSection, role: Role, permissions?: string[]) =>
  (!s.roles || s.roles.includes(role)) && (!s.permission || !permissions || permissions.includes(s.permission));

export function visibleGroups(active: ModuleId[], role: Role, permissions?: string[]): NavGroup[] {
  // Client accounts are outsiders: the Client Portal is all they see.
  const groups = role === 'client' ? NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => i.path === '/portal') })) : NAV_GROUPS;
  return groups.map((g) => ({
    ...g,
    items: g.items
      .filter((i) => (i.module === null || active.includes(i.module)) && (!i.roles || i.roles.includes(role)))
      .map((i) => (i.sections ? { ...i, sections: i.sections.filter((s) => sectionAllowed(s, role, permissions)) } : i)),
  })).filter((g) => g.items.length > 0);
}

export const sectionPath = (item: Pick<NavItem, 'path'>, s: NavSection) => s.path ?? (s.id ? `${item.path}/${s.id}` : item.path);

/** Every URL a user may open from the menu: module pages and pages grouped under a module (Administration). */
export const allowedPaths = (groups: NavGroup[]) =>
  new Set(groups.flatMap((g) => g.items.flatMap((i) => [i.path, ...(i.sections ?? []).filter((s) => s.path).map((s) => s.path!)])));

export const SECURITY_ICON = ShieldCheck;
