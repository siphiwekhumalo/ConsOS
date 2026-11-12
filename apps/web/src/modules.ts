import {
  Award,
  BarChart3,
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
  Columns3,
  FileInput,
  FileOutput,
  FileQuestion,
  FileSearch,
  FileWarning,
  FolderKanban,
  FunctionSquare,
  HardHat,
  Inbox,
  LayoutDashboard,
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
} from 'lucide-react';
import type { ModuleId, Role } from './api';

/** One page or aspect of a module: `${item.path}/${id}`, or the module dashboard when id is ''. */
export interface NavSection {
  id: string;
  label: string;
  icon: LucideIcon;
  /** Narrower than the module's roles, when only some users may open this section. */
  roles?: Role[];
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
        path: '/commercial', label: 'Commercial Intake', icon: Inbox, module: 'mod_commercial', moduleNo: 0, roles: COMMERCIAL, live: true, description: 'Client JCE intake, scoping and baseline lock',
        sections: [overview, { id: 'board', label: 'Estimate board', icon: Columns3 }],
      },
      {
        path: '/crm', label: 'CRM & Bids', icon: BriefcaseBusiness, module: 'mod_crm', moduleNo: 2, roles: COMMERCIAL, live: true, description: 'Clients, tender pipeline and follow-ups',
        sections: [
          overview,
          { id: 'pipeline', label: 'Tender pipeline', icon: Target },
          { id: 'clients', label: 'Clients', icon: Building2 },
          { id: 'activities', label: 'Activity log', icon: Phone },
          { id: 'closed', label: 'Won and lost', icon: Award },
        ],
      },
      { path: '/estimating', label: 'Estimating', icon: Calculator, module: 'mod_estimating', moduleNo: 4, roles: COMMERCIAL, live: false, description: 'Takeoffs, unit rates and BOQs' },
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
      { path: '/portal', label: 'Client Portal', icon: Eye, module: 'mod_portal', moduleNo: 9, roles: ['owner', 'admin', 'project_manager'], live: false, description: 'Owner progress views and sign-offs' },
      { path: '/audit', label: 'Audit Trail', icon: ScrollText, module: null, roles: LEDGER, live: true, description: 'Tamper-evident ledger' },
      { path: '/settings/users', label: 'Users & access', icon: UserCog, module: null, roles: ADMINS, live: true, description: 'Invite people and manage roles' },
    ],
  },
];

export const ALL_NAV = NAV_GROUPS.flatMap((g) => g.items);

export function visibleGroups(active: ModuleId[], role: Role): NavGroup[] {
  return NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items
      .filter((i) => (i.module === null || active.includes(i.module)) && (!i.roles || i.roles.includes(role)))
      .map((i) => (i.sections ? { ...i, sections: i.sections.filter((s) => !s.roles || s.roles.includes(role)) } : i)),
  })).filter((g) => g.items.length > 0);
}

export const sectionPath = (item: Pick<NavItem, 'path'>, s: NavSection) => (s.id ? `${item.path}/${s.id}` : item.path);

export const SECURITY_ICON = ShieldCheck;
