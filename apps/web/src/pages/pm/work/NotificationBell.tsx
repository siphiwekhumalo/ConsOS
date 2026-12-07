import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Bell } from 'lucide-react';
import { invApi } from '../../../api-work';
import { cx } from '../../../components/ui';

/** Approvals asked of you and decisions on what you submitted. Checks every minute. */
export function NotificationBell() {
  const [data, setData] = useState<Awaited<ReturnType<typeof invApi.notifications>>>();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useEffect(() => {
    const load = () => void invApi.notifications().then(setData, () => undefined);
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  if (!data) return null;
  return (
    <div className="relative" ref={ref}>
      <button type="button" className="relative rounded-lg p-2 text-ink-2 hover:bg-surface-3" aria-label={`Notifications${data.unread ? `, ${data.unread} unread` : ''}`} onClick={() => setOpen(!open)}>
        <Bell className="size-4" />
        {data.unread > 0 && <span className="absolute right-1 top-1 grid size-4 place-items-center rounded-full bg-critical text-[10px] font-semibold text-white">{Math.min(data.unread, 9)}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-80 overflow-hidden rounded-xl border border-line bg-surface shadow-pop">
          <div className="flex items-center justify-between border-b border-line px-3 py-2 text-sm font-medium">
            Notifications
            {data.unread > 0 && <button className="text-xs text-brand hover:underline" onClick={async () => { await invApi.markRead(); setData({ ...data, unread: 0, items: data.items.map((i) => ({ ...i, readAt: i.readAt ?? new Date().toISOString() })) }); }}>Mark all read</button>}
          </div>
          <ul className="max-h-96 divide-y divide-line overflow-auto">
            {data.items.length === 0 && <li className="px-3 py-4 text-sm text-ink-3">Nothing yet.</li>}
            {data.items.map((n) => (
              <li key={n.id}>
                <button type="button" className={cx('w-full px-3 py-2 text-left hover:bg-surface-3', !n.readAt && 'bg-brand-soft/40')} onClick={async () => { if (!n.readAt) await invApi.markRead([n.id]); setOpen(false); if (n.link) navigate(n.link); }}>
                  <div className="text-sm text-ink">{n.title}</div>
                  {n.body && <div className="text-xs text-ink-3">{n.body}</div>}
                  <div className="text-[11px] text-ink-3">{new Date(n.createdAt).toLocaleString('en-ZA')}</div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
