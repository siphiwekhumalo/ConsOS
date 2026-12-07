/**
 * Turning an RFI, a site instruction or a PM issue into a draft variation.
 * Pure: the controller loads the source, this fills in the variation.
 */

export type SourceKind = 'rfi' | 'si' | 'issue';

export interface QuerySource {
  kind: 'rfi' | 'si';
  ref: string;
  subject: string;
  detail: string;
  party: string;
  raisedOn: string;
  response: string | null;
  respondedOn: string | null;
  timeImpactDays: number;
}
export interface IssueSource {
  kind: 'issue';
  ref: string;
  title: string;
  description: string;
  mitigation: string;
  raisedOn: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * The variation's fields. The notice date is when the change became known:
 * the day a site instruction was given, the day an RFI's answer arrived (or it
 * was raised, if still unanswered), the day an issue was logged. Time bars run
 * from that date, so it errs early rather than late.
 */
export function variationFromSource(src: QuerySource | IssueSource) {
  if (src.kind === 'issue') {
    const parts = [src.description.trim(), src.mitigation.trim() && `Action: ${src.mitigation.trim()}`].filter(Boolean);
    return {
      title: clip(src.title, 200),
      description: clip(`From issue ${src.ref}.${parts.length ? `\n\n${parts.join('\n\n')}` : ''}`, 5000),
      instructionRef: src.ref,
      notifiedOn: src.raisedOn,
      timeImpactDays: 0,
    };
  }
  const what = src.kind === 'si' ? `Site instruction ${src.ref} from ${src.party}` : `RFI ${src.ref} to ${src.party}`;
  const parts = [src.detail.trim(), src.response && `Response${src.respondedOn ? ` (${src.respondedOn})` : ''}: ${src.response.trim()}`].filter(Boolean);
  return {
    title: clip(src.subject, 200),
    description: clip(`${what}.${parts.length ? `\n\n${parts.join('\n\n')}` : ''}`, 5000),
    instructionRef: clip(`${src.ref} (${src.party})`, 100),
    notifiedOn: src.kind === 'rfi' ? (src.respondedOn ?? src.raisedOn) : src.raisedOn,
    timeImpactDays: src.timeImpactDays,
  };
}

/** The next VO-nnn on a project, after the highest one used (other refs are ignored). */
export function nextVariationRef(existing: string[]) {
  let max = 0;
  for (const r of existing) {
    const m = /^VO-(\d+)$/i.exec(r.trim());
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `VO-${String(max + 1).padStart(3, '0')}`;
}
