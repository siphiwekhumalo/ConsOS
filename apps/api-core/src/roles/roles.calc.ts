/** Pure helpers for role management (unit-tested in test/rbac.test.ts). */

/**
 * A stable key for a custom role from its name: "Site Clerk (North)" -> "c_site_clerk_north".
 * The c_ prefix keeps custom keys apart from the built-in role names.
 */
export function roleKey(name: string) {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return `c_${base || 'role'}`;
}

/** Requested permissions the actor does not hold and so may not hand out. */
export function ungrantable(held: ReadonlySet<string>, requested: string[]) {
  return requested.filter((k) => !held.has(k));
}
