import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router';
import type { Me } from '../api';
import { ALL_NAV } from '../modules';

/**
 * The open section of a module page, from the URL (`/finance/payables`).
 * '' is the module's overview dashboard. A section the user may not open, or
 * one that does not exist, falls back to the overview.
 */
export function useSection<T extends string>(modulePath: string, me: Me): [T | '', (s: T | '') => void] {
  const { section = '' } = useParams();
  const navigate = useNavigate();
  const item = ALL_NAV.find((n) => n.path === modulePath);
  const allowed = (item?.sections ?? []).filter((s) => !s.roles || s.roles.includes(me.user.role)).map((s) => s.id);
  const valid = allowed.includes(section);
  useEffect(() => {
    if (!valid) navigate(modulePath, { replace: true });
  }, [valid, modulePath, navigate]);
  const set = (s: T | '') => navigate(s ? `${modulePath}/${s}` : modulePath);
  return [(valid ? section : '') as T | '', set];
}
