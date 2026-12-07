import { Inject, Injectable } from '@nestjs/common';
import { schema, type UserRole } from '@constructos/db';
import { DatabaseService } from '../database/database.module';
import { APP_CONFIG, type AppConfig } from '../config';
import { REDIS, type MaybeRedis } from '../redis/redis.module';
import { CONFIGURABLE_SYSTEM_ROLES, cleanPermissions, defaultPermissions } from './permissions';

/** What the access guard needs about one organisation's roles. */
interface TenantAccess {
  /** userId -> [role, customRoleId] from the database (the token's role can be up to 15 minutes old). */
  users: Record<string, [UserRole, string | null, boolean]>;
  /** custom role id -> permissions */
  custom: Record<string, string[]>;
  /** built-in role -> permissions, where the organisation has changed the defaults */
  overrides: Partial<Record<UserRole, string[]>>;
}

export interface Effective {
  role: UserRole;
  customRoleId: string | null;
  active: boolean;
  permissions: Set<string>;
}

/**
 * Resolves what a user may do from their role, read from the database (not
 * the token), so a change of role or permissions takes effect within
 * ENTITLEMENT_CACHE_SECONDS on every API task. Cached like entitlements.
 */
@Injectable()
export class PermissionsService {
  private readonly memory = new Map<string, { access: TenantAccess; expires: number }>();

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: MaybeRedis,
  ) {}

  async effective(tenantId: string, userId: string, tokenRole: UserRole): Promise<Effective> {
    const access = await this.access(tenantId);
    const [role, customRoleId, active] = access.users[userId] ?? [tokenRole, null, false];
    // A client account can never become staff through a cached or stale role, nor the reverse.
    if ((role === 'client') !== (tokenRole === 'client')) return { role: tokenRole, customRoleId: null, active: false, permissions: new Set() };
    return { role, customRoleId, active, permissions: new Set(this.permissionsFor(access, role, customRoleId)) };
  }

  /** Permissions of a built-in role in this organisation (its changes, else the defaults). */
  async rolePermissions(tenantId: string, role: UserRole) {
    return this.permissionsFor(await this.access(tenantId), role, null);
  }

  private permissionsFor(access: TenantAccess, role: UserRole, customRoleId: string | null) {
    if (role === 'owner' || role === 'client') return defaultPermissions(role);
    if (customRoleId && access.custom[customRoleId]) return access.custom[customRoleId]!;
    if (CONFIGURABLE_SYSTEM_ROLES.includes(role) && access.overrides[role]) return access.overrides[role]!;
    return defaultPermissions(role);
  }

  async invalidate(tenantId: string) {
    this.memory.delete(tenantId);
    await this.redis?.del(this.key(tenantId)).catch(() => undefined);
  }

  private key(tenantId: string) {
    return `access:${tenantId}`;
  }

  private async access(tenantId: string): Promise<TenantAccess> {
    const cached = await this.readCache(tenantId);
    if (cached) return cached;
    const access = await this.db.forTenant(tenantId, async (tx) => {
      const [users, roles] = await Promise.all([
        tx.select({ id: schema.users.id, role: schema.users.role, customRoleId: schema.users.customRoleId, isActive: schema.users.isActive }).from(schema.users),
        tx.select({ id: schema.roles.id, key: schema.roles.key, isSystem: schema.roles.isSystem, permissions: schema.roles.permissions }).from(schema.roles),
      ]);
      const out: TenantAccess = { users: {}, custom: {}, overrides: {} };
      for (const u of users) out.users[u.id] = [u.role, u.customRoleId, u.isActive];
      for (const r of roles) {
        if (r.isSystem) out.overrides[r.key as UserRole] = cleanPermissions(r.permissions);
        else out.custom[r.id] = cleanPermissions(r.permissions);
      }
      return out;
    });
    await this.writeCache(tenantId, access);
    return access;
  }

  private async readCache(tenantId: string): Promise<TenantAccess | null> {
    if (this.redis) {
      const raw = await this.redis.get(this.key(tenantId)).catch(() => null);
      return raw ? (JSON.parse(raw) as TenantAccess) : null;
    }
    const hit = this.memory.get(tenantId);
    return hit && hit.expires > Date.now() ? hit.access : null;
  }

  private async writeCache(tenantId: string, access: TenantAccess) {
    const ttl = this.config.ENTITLEMENT_CACHE_SECONDS;
    if (ttl === 0) return;
    if (this.redis) {
      await this.redis.set(this.key(tenantId), JSON.stringify(access), 'EX', ttl).catch(() => undefined);
      return;
    }
    this.memory.set(tenantId, { access, expires: Date.now() + ttl * 1000 });
  }
}
