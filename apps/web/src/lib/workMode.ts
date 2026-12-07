import { useEffect, useState } from 'react';

/**
 * The Project Management mode switch: which part of the work you are doing.
 * A per-person navigation and colour preference only. It never changes what
 * anyone may do, and switching keeps the record you are on open.
 */
export type WorkMode = 'projects' | 'scoping' | 'planning' | 'execution' | 'invoicing';

export const WORK_MODES: { id: WorkMode; label: string; accent: string; hint: string }[] = [
  { id: 'projects', label: 'Projects', accent: '#2f5bd3', hint: 'Tasks, milestones, risks, meetings' },
  { id: 'scoping', label: 'Scoping', accent: '#9e1981', hint: 'Jobs, scope, pricing and approval' },
  { id: 'planning', label: 'Planning', accent: '#0069b4', hint: 'Work packs, SA/SNA and the PPM board' },
  { id: 'execution', label: 'Execution', accent: '#e63719', hint: 'Progress, labour actuals, gate times, crews' },
  { id: 'invoicing', label: 'Invoicing', accent: '#13a538', hint: 'Actuals, invoices, JCCs, transmittals, payment' },
];

const KEY = 'constructos.pm.mode';
const EVENT = 'constructos:pm-mode';

function read(): WorkMode {
  try {
    const v = localStorage.getItem(KEY);
    return WORK_MODES.some((m) => m.id === v) ? (v as WorkMode) : 'projects';
  } catch {
    return 'projects';
  }
}

export function setWorkMode(mode: WorkMode) {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // private window: the mode lasts for this page only
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: mode }));
}

/** The current mode, shared by the sidebar and the page, kept in step across tabs. */
export function useWorkMode(): [WorkMode, (m: WorkMode) => void] {
  const [mode, setMode] = useState<WorkMode>(read);
  useEffect(() => {
    const onChange = (e: Event) => setMode((e as CustomEvent<WorkMode>).detail ?? read());
    const onStorage = (e: StorageEvent) => e.key === KEY && setMode(read());
    window.addEventListener(EVENT, onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EVENT, onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return [mode, setWorkMode];
}

export const modeMeta = (m: WorkMode) => WORK_MODES.find((x) => x.id === m)!;
