import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import type { UserRole } from '@constructos/db';
import { AppModule } from '../src/app.module';
import { IS_PUBLIC, REQUIRED_PERMISSION } from '../src/auth/decorators';
import { ANY_USER, CLIENT_ONLY, CONFIGURABLE_SYSTEM_ROLES, PERMISSIONS, PERMISSION_KEYS, cleanPermissions, defaultPermissions } from '../src/auth/permissions';
import { roleKey, ungrantable } from '../src/roles/roles.calc';
import before from './fixtures/route-roles.before.json';

/**
 * The safety net for role-based access control:
 *  1. every route is public or names a real permission (no route is open by accident);
 *  2. the default permissions reproduce, route by route, the roles each route
 *     allowed before roles became configurable (fixtures/route-roles.before.json).
 */

interface Route {
  controller: string;
  handler: string;
  method: string;
  path: string;
  public: boolean;
  permission: string | undefined;
}

const ALL_ROLES: UserRole[] = ['owner', 'admin', 'project_manager', 'finance', 'site_foreman', 'viewer', 'client'];
const STAFF = ALL_ROLES.filter((r) => r !== 'client');

function routes(): Route[] {
  const mod = AppModule.forRoot({} as never);
  const out: Route[] = [];
  for (const ctrl of mod.controllers ?? []) {
    const base = String(Reflect.getMetadata(PATH_METADATA, ctrl) ?? '');
    for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
      if (name === 'constructor') continue;
      const handler = ctrl.prototype[name];
      if (typeof handler !== 'function') continue;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (method === undefined) continue;
      const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
      const path = ('/' + [base, sub].filter((s) => s && s !== '/').join('/')).replace(/\/+/g, '/');
      const meta = (key: string) => Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, ctrl);
      out.push({
        controller: ctrl.name,
        handler: name,
        method: RequestMethod[method]!,
        path,
        public: meta(IS_PUBLIC) === true,
        permission: meta(REQUIRED_PERMISSION),
      });
    }
  }
  return out;
}

/**
 * Routes whose handler narrowed access in code (requireRole) before roles were
 * configurable. The snapshot only recorded the decorator, so these are what the
 * route really allowed.
 */
const ENFORCED_IN_HANDLER: Record<string, UserRole[]> = {
  // estimates.controller EDITORS
  'EstimatesController.create': ['owner', 'admin', 'project_manager', 'finance'],
  'EstimatesController.addLine': ['owner', 'admin', 'project_manager', 'finance'],
  'EstimatesController.updateLine': ['owner', 'admin', 'project_manager', 'finance'],
  'EstimatesController.removeLine': ['owner', 'admin', 'project_manager', 'finance'],
  'EstimatesController.importAi': ['owner', 'admin', 'project_manager', 'finance'],
  // payables.controller APPROVE
  'PayablesController.approve': ['owner', 'admin', 'finance'],
  'PayablesController.void': ['owner', 'admin', 'finance'],
  // subcontracts.controller CERTIFIERS
  'SubcontractsController.certify': ['owner', 'admin', 'finance'],
};

const holders = (key: string) => (key === ANY_USER ? ALL_ROLES : ALL_ROLES.filter((r) => defaultPermissions(r).includes(key)));

describe('permission catalogue', () => {
  it('has unique keys, each held by the owner unless it is client-only', () => {
    expect(PERMISSION_KEYS.size).toBe(PERMISSIONS.length);
    const owner = new Set(defaultPermissions('owner'));
    for (const p of PERMISSIONS) expect(owner.has(p.key) || CLIENT_ONLY.has(p.key), p.key).toBe(true);
  });

  it('never gives a staff role a client-only permission, nor a client a staff one', () => {
    for (const r of STAFF) for (const k of defaultPermissions(r)) expect(CLIENT_ONLY.has(k), `${r} ${k}`).toBe(false);
    expect(defaultPermissions('client').sort()).toEqual(['portal.signoff', 'portal.view']);
  });

  it('cleans stored permission lists (unknown and client-only keys dropped, sorted, unique)', () => {
    expect(cleanPermissions(['projects.view', 'nope', 'portal.signoff', 'diary.view', 'projects.view'])).toEqual(['diary.view', 'projects.view']);
  });

  it('only lets organisations reconfigure staff roles other than owner', () => {
    expect(CONFIGURABLE_SYSTEM_ROLES).not.toContain('owner');
    expect(CONFIGURABLE_SYSTEM_ROLES).not.toContain('client');
  });
});

describe('role management helpers', () => {
  it('derives custom role keys that the database accepts and never clash with built-in roles', () => {
    const ok = /^[a-z][a-z0-9_]{1,40}$/;
    for (const name of ['Site Clerk (North)', 'Admin', '1st line', '', 'Ünïcode Rôle', 'x'.repeat(80)]) {
      const k = roleKey(name);
      expect(k, name).toMatch(ok);
      expect(CONFIGURABLE_SYSTEM_ROLES as string[]).not.toContain(k);
    }
    expect(roleKey('Site Clerk (North)')).toBe('c_site_clerk_north');
  });

  it('lists the permissions an actor cannot hand out', () => {
    expect(ungrantable(new Set(['a', 'b']), ['a', 'c', 'd'])).toEqual(['c', 'd']);
    expect(ungrantable(new Set(['a']), [])).toEqual([]);
  });

  it('exposes the roles API only to people who manage roles (pickers need users.manage)', () => {
    const r = routes().filter((x) => x.controller === 'RolesController');
    expect(r.filter((x) => x.handler !== 'assignable').every((x) => x.permission === 'roles.manage')).toBe(true);
    expect(r.find((x) => x.handler === 'assignable')?.permission).toBe('users.manage');
  });
});

describe('every route', () => {
  const all = routes();

  it('finds the routes', () => {
    expect(all.length).toBeGreaterThan(before.length);
  });

  it('is public or requires a real permission', () => {
    const bad = all.filter((r) => !r.public && !(r.permission === ANY_USER || PERMISSION_KEYS.has(r.permission ?? '')));
    expect(bad.map((r) => `${r.method} ${r.path} (${r.controller}.${r.handler}): ${r.permission ?? 'none'}`)).toEqual([]);
  });

  it('is only reachable by clients through the portal or the session routes', () => {
    const forClients = all.filter((r) => !r.public && holders(r.permission!).includes('client')).map((r) => r.path);
    for (const path of forClients) expect(path, path).toMatch(/^\/(portal|me|auth)(\/|$)/);
  });

  it('keeps the access each route had before roles were configurable', () => {
    const now = new Map(all.map((r) => [`${r.controller}.${r.handler}`, r]));
    const diffs: string[] = [];
    for (const old of before) {
      const r = now.get(`${old.controller}.${old.handler}`);
      if (!r) continue; // route removed since the snapshot
      if (old.public) {
        if (!r.public) diffs.push(`${old.path}: was public`);
        continue;
      }
      // roles: null meant any signed-in staff member (clients were confined to the portal).
      const expected = new Set<UserRole>(ENFORCED_IN_HANDLER[`${old.controller}.${old.handler}`] ?? (old.roles ? (old.roles as UserRole[]) : STAFF));
      const got = new Set(holders(r.permission!));
      if (!old.roles) got.delete('client');
      const same = expected.size === got.size && [...expected].every((x) => got.has(x));
      if (!same) diffs.push(`${old.method} ${old.path} [${r.permission}]: was ${[...expected].join(',')}; now ${[...got].join(',')}`);
    }
    expect(diffs).toEqual([]);
  });
});
