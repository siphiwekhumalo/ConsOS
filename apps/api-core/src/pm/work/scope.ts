import { ForbiddenException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { schema, type Tx } from '@constructos/db';
import type { Principal } from '../../auth/auth.types';
import { can } from '../../auth/permissions';

/**
 * Site scope: which sites' work a person sees. Holders of pm.all_sites see
 * every site (null); everyone else sees only the sites they are allocated to.
 * No allocation means no sites, never all of them.
 */
export async function visibleSiteIds(tx: Tx, p: Principal): Promise<string[] | null> {
  if (can(p, 'pm.all_sites')) return null;
  const rows = await tx.select({ siteId: schema.pmUserSites.siteId }).from(schema.pmUserSites).where(eq(schema.pmUserSites.userId, p.userId));
  return rows.map((r) => r.siteId);
}

export async function assertSiteVisible(tx: Tx, p: Principal, siteId: string) {
  const ids = await visibleSiteIds(tx, p);
  if (ids && !ids.includes(siteId)) throw new ForbiddenException('You are not allocated to that site');
}
