import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { ChevronDown, ChevronRight, LogOut, Menu, Monitor, Moon, Search, Sun, X } from 'lucide-react';
import type { Me } from '../../api';
import { label } from '../../lib/format';
import { useTheme, type ThemePref } from '../../lib/theme';
import { useCrumb } from '../../lib/crumb';
import { ALL_NAV, sectionPath, type NavGroup, type NavItem } from '../../modules';
import { Avatar, cx } from '../ui';
import { enter } from '../../lib/motion';
import { WORK_MODES, useWorkMode, type WorkMode } from '../../lib/workMode';
import { CommandPalette } from './CommandPalette';

export function AppShell({ me, groups, onLogout, children }: { me: Me; groups: NavGroup[]; onLogout: () => void; children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setMobileOpen(false), [location.pathname]);

  // Moving to another page: start at the top and ease the content in. A module's own
  // sections (/finance → /finance/payables) count as the same page; their tabs animate instead.
  const mainRef = useRef<HTMLElement>(null);
  const pageKey = pageOf(location.pathname, groups);
  const shownPage = useRef(pageKey);
  useEffect(() => {
    if (shownPage.current === pageKey) return; // first load, or React re-running the effect
    shownPage.current = pageKey;
    window.scrollTo({ top: 0 });
    enter(mainRef.current, { distance: 8, duration: 240 });
  }, [pageKey]);

  // Module accordions: going into a module opens it and folds the others away;
  // the chevrons open or close any module by hand.
  const items = groups.flatMap((g) => g.items);
  const current = items.find((i) => i.sections?.length && inItem(location.pathname, i));
  const [openModules, setOpenModules] = useState<Set<string>>(() => new Set(current ? [current.path] : []));
  useEffect(() => {
    if (current) setOpenModules(new Set([current.path]));
  }, [current?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleModule = (path: string) =>
    setOpenModules((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="min-h-screen bg-bg lg:pl-64">
      {/* Sidebar */}
      <aside
        className={cx(
          'fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-line bg-sidebar transition-transform lg:translate-x-0',
          mobileOpen ? 'translate-x-0 shadow-pop' : '-translate-x-full',
        )}
      >
        <div className="flex h-14 items-center gap-2.5 border-b border-line px-4">
          <Logo />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold leading-tight text-ink">ConstructOS</div>
            <div className="truncate text-xs text-ink-3" title={me.tenant.name}>
              {me.tenant.name}
            </div>
          </div>
          <button className="rounded-md p-1 text-ink-3 lg:hidden" onClick={() => setMobileOpen(false)} aria-label="Close menu">
            <X className="size-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-3" aria-label="Main">
          {/* Workspace-wide pages first, then one category per module. Each category is
              the module itself: an accordion over its pages. */}
          <div className="space-y-0.5">
            {items.filter((i) => !i.sections?.length).map((item) => (
              <NavLink
                key={item.path}
                to={item.path}
                end={item.path === '/'}
                className={({ isActive }) =>
                  cx(
                    'group flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[13.5px] font-medium transition-colors',
                    isActive ? 'bg-brand-soft text-brand-ink' : 'text-ink-2 hover:bg-surface-3 hover:text-ink',
                  )
                }
              >
                <item.icon className="size-4 shrink-0" strokeWidth={1.85} />
                <span className="flex-1 truncate">{item.label}</span>
              </NavLink>
            ))}
          </div>
          <div className="mt-4 space-y-1 border-t border-line pt-3">
            {items.filter((i) => i.sections?.length).map((item) => (
              <ModuleCategory key={item.path} item={item} open={openModules.has(item.path)} onToggle={() => toggleModule(item.path)} />
            ))}
          </div>
        </nav>

        <div className="border-t border-line p-3">
          <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5">
            <Avatar name={me.user.fullName} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-medium text-ink">{me.user.fullName}</div>
              <div className="truncate text-xs capitalize text-ink-3">{label(me.user.role)}</div>
            </div>
          </div>
        </div>
      </aside>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-[var(--overlay)] lg:hidden" onClick={() => setMobileOpen(false)} />}

      {/* Top bar */}
      <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-line bg-surface/85 px-4 backdrop-blur-md md:px-6">
        <button className="rounded-md p-1.5 text-ink-2 hover:bg-surface-3 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
          <Menu className="size-5" />
        </button>
        <Breadcrumbs />
        <div className="ml-auto flex items-center gap-1.5">
          <button
            onClick={() => setPaletteOpen(true)}
            className="hidden h-8 w-64 items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 text-[13px] text-ink-3 transition hover:border-line-strong md:flex"
          >
            <Search className="size-4" />
            Search or jump to…
            <kbd className="ml-auto rounded border border-line bg-surface px-1.5 font-sans text-[11px] font-medium">Ctrl K</kbd>
          </button>
          <button className="rounded-lg p-2 text-ink-2 hover:bg-surface-3 md:hidden" onClick={() => setPaletteOpen(true)} aria-label="Search">
            <Search className="size-4" />
          </button>
          <ThemeMenu />
          <UserMenu me={me} onLogout={onLogout} />
        </div>
      </header>

      <main ref={mainRef} className="mx-auto w-full max-w-[1400px] px-4 py-6 md:px-8 md:py-8">{children}</main>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} groups={groups} />
    </div>
  );
}

/** Which page a URL is, ignoring the module section: /finance and /finance/payables are one page. */
function pageOf(pathname: string, groups: NavGroup[]) {
  for (const item of groups.flatMap((g) => g.items)) {
    if (!item.sections?.length || !inModule(pathname, item.path)) continue;
    const rest = pathname.slice(item.path.length + 1);
    if (rest === '' || item.sections.some((s) => s.id && s.id === rest)) return item.path;
  }
  return pathname;
}

const inModule = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);
/** Inside a module: its own pages, or a page grouped under it (Administration). */
const inItem = (pathname: string, item: NavItem) => inModule(pathname, item.path) || Boolean(item.sections?.some((s) => s.path && inModule(pathname, s.path)));

/** A module as a sidebar category: its name is the heading, and the heading opens its pages. */
function ModuleCategory({ item, open, onToggle }: { item: NavItem; open: boolean; onToggle: () => void }) {
  const { pathname } = useLocation();
  const active = inItem(pathname, item);
  const listId = `nav-${item.path.replace(/\W/g, '')}`;
  // Project Management: the mode picks which pages show; pages without modes show in every mode.
  const [mode, setMode] = useWorkMode();
  const hasModes = Boolean(item.sections?.some((s) => s.modes));
  const sections = hasModes ? item.sections!.filter((s) => !s.modes || s.modes.includes(mode)) : item.sections!;
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={listId}
        className={cx(
          'group flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[11.5px] font-semibold uppercase tracking-wider transition-colors',
          active ? 'text-brand-ink' : 'text-ink-3 hover:bg-surface-3 hover:text-ink',
          active && !open && 'bg-brand-soft',
        )}
      >
        <item.icon className="size-3.5 shrink-0" strokeWidth={2} />
        <span className="flex-1 truncate">{item.label}</span>
        {!item.live && (
          <span className="rounded border border-dashed border-line-strong px-1 text-[9px] font-medium normal-case tracking-normal text-ink-3" title="Design preview with sample data">
            Preview
          </span>
        )}
        <ChevronDown className={cx('size-3.5 shrink-0 transition-transform duration-200 ease-out', open ? 'rotate-0' : '-rotate-90')} aria-hidden />
      </button>
      {/* Height animates from 0 to the list's natural height (grid rows 0fr → 1fr); closed, the links are inert. */}
      <div
        className={cx('grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.2,0.7,0.2,1)]', open ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}
        inert={!open}
      >
        <ul id={listId} className="min-h-0 space-y-0.5 overflow-hidden pl-3">
          <li aria-hidden className="h-0.5" />
          {hasModes && (
            <li className="pb-1">
              <ModeSwitch mode={mode} onChange={setMode} />
            </li>
          )}
          {sections.map((s) => (
            <li key={s.id}>
              <NavLink
                to={sectionPath(item, s)}
                end
                className={({ isActive }) =>
                  cx(
                    'flex h-7 items-center gap-2 rounded-md px-2 text-[13px] transition-colors',
                    isActive ? 'bg-brand-soft font-medium text-brand-ink' : 'text-ink-2 hover:bg-surface-3 hover:text-ink',
                  )
                }
              >
                <s.icon className="size-3.5 shrink-0" strokeWidth={1.85} />
                <span className="truncate">{s.label}</span>
              </NavLink>
            </li>
          ))}
          <li aria-hidden className="h-1.5" />
        </ul>
      </div>
    </div>
  );
}

/** The work mode as a row of coloured chips; the chosen mode's colour marks it. */
function ModeSwitch({ mode, onChange }: { mode: WorkMode; onChange: (m: WorkMode) => void }) {
  return (
    <div role="radiogroup" aria-label="Work mode" className="flex flex-wrap gap-1">
      {WORK_MODES.map((m) => {
        const on = m.id === mode;
        return (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={on}
            title={m.hint}
            onClick={() => onChange(m.id)}
            className={cx('h-6 rounded-md border px-1.5 text-[11px] font-medium transition-colors', on ? 'text-white' : 'border-line text-ink-2 hover:bg-surface-3')}
            style={on ? { backgroundColor: m.accent, borderColor: m.accent } : undefined}
          >
            {m.label}
          </button>
        );
      })}
    </div>
  );
}

function Logo() {
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-gradient-to-br from-[#2f5bd3] to-[#1d3f9e] shadow-card">
      <svg viewBox="0 0 24 24" className="size-[18px]" fill="none" aria-hidden>
        <path d="M4 20V9l8-5 8 5v11" stroke="white" strokeWidth="2" strokeLinejoin="round" />
        <path d="M9 20v-6h6v6" stroke="#f59e0b" strokeWidth="2" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
export { Logo };

/** Every page the menu knows: module roots, plus pages grouped under a module (e.g. /audit). */
const CRUMB_ROOTS: Pick<NavItem, 'path' | 'label' | 'sections'>[] = ALL_NAV.flatMap((n) => [
  n,
  ...(n.sections ?? []).filter((s) => s.path).map((s) => ({ path: s.path!, label: s.label, sections: undefined })),
]);

function Breadcrumbs() {
  const { pathname } = useLocation();
  // Longest menu path that prefixes the URL.
  const root =
    [...CRUMB_ROOTS]
      .sort((a, b) => b.path.length - a.path.length)
      .find((n) => (n.path === '/' ? pathname === '/' : pathname === n.path || pathname.startsWith(`${n.path}/`))) ?? CRUMB_ROOTS[0]!;
  const crumb = useCrumb();
  // A module section ("/finance/payables") shows the section's name; deeper pages show their own crumb.
  const sectionId = pathname.slice(root.path.length + 1).split('/')[0] ?? '';
  const section = root.sections?.find((s) => s.id && s.id === sectionId);
  const detail = section && pathname === `${root.path}/${section.id}` ? section.label : crumb;
  const parts = pathname === root.path ? [''] : ['', 'detail'];
  return (
    <nav className="flex min-w-0 items-center gap-1.5 text-sm" aria-label="Breadcrumb">
      <Link to={root.path} className={cx('truncate font-medium', parts.length > 1 ? 'text-ink-3 hover:text-ink' : 'text-ink')}>
        {root.label}
      </Link>
      {parts.length > 1 && (
        <>
          <ChevronRight className="size-3.5 shrink-0 text-ink-3" />
          <span className="truncate font-medium text-ink">{detail ?? '…'}</span>
        </>
      )}
    </nav>
  );
}

function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  return { open, setOpen, ref };
}

function ThemeMenu() {
  const { pref, setPref } = useTheme();
  const { open, setOpen, ref } = usePopover();
  const options: { id: ThemePref; label: string; icon: typeof Sun }[] = [
    { id: 'light', label: 'Light', icon: Sun },
    { id: 'dark', label: 'Dark', icon: Moon },
    { id: 'system', label: 'System', icon: Monitor },
  ];
  const Current = options.find((o) => o.id === pref)!.icon;
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(!open)} className="rounded-lg p-2 text-ink-2 hover:bg-surface-3" aria-label="Theme">
        <Current className="size-4" />
      </button>
      {open && (
        <div className="absolute right-0 mt-1.5 w-36 rounded-xl border border-line bg-surface p-1 shadow-pop">
          {options.map((o) => (
            <button
              key={o.id}
              onClick={() => {
                setPref(o.id);
                setOpen(false);
              }}
              className={cx('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]', pref === o.id ? 'bg-surface-3 font-medium text-ink' : 'text-ink-2 hover:bg-surface-3')}
            >
              <o.icon className="size-4" />
              {o.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function UserMenu({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const { open, setOpen, ref } = usePopover();
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(!open)} className="ml-1 rounded-full" aria-label="Account">
        <Avatar name={me.user.fullName} />
      </button>
      {open && (
        <div className="absolute right-0 mt-1.5 w-64 rounded-xl border border-line bg-surface shadow-pop">
          <div className="border-b border-line p-3">
            <div className="text-sm font-medium text-ink">{me.user.fullName}</div>
            <div className="truncate text-xs text-ink-3">{me.user.email}</div>
            <div className="mt-2 flex items-center gap-1.5 text-xs text-ink-2">
              <span className="truncate">{me.tenant.name}</span>
              <span className="text-ink-3">·</span>
              <span className="capitalize">{label(me.tenant.tier)}</span>
            </div>
          </div>
          <div className="p-1">
            <button onClick={onLogout} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-ink-2 hover:bg-surface-3 hover:text-ink">
              <LogOut className="size-4" /> Sign out
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
