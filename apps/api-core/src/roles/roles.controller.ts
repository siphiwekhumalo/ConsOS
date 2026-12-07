import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appendAudit, schema, type Tx, type UserRole } from '@constructos/db';
import { DatabaseService } from '../database/database.module';
import { CurrentUser, Permission } from '../auth/decorators';
import { ZodBodyPipe } from '../common/zod-body.pipe';
import { PermissionsService } from '../auth/permissions.service';
import { CONFIGURABLE_SYSTEM_ROLES, PERMISSIONS, cleanPermissions, defaultPermissions } from '../auth/permissions';
import type { Principal } from '../auth/auth.types';
import { roleKey, ungrantable } from './roles.calc';

const R = schema.roles;
const U = schema.users;

const BUILT_IN_NAMES: Record<UserRole, string> = {
  owner: 'Owner',
  admin: 'Administrator',
  project_manager: 'Project manager',
  finance: 'Finance',
  site_foreman: 'Site foreman',
  viewer: 'Viewer',
  client: 'Client',
};

const Perms = z.array(z.string().max(80)).max(500);
const Create = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).default(''),
  permissions: Perms,
});
const Update = z
  .object({ name: z.string().trim().min(1).max(80).optional(), description: z.string().trim().max(500).optional(), permissions: Perms.optional() })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
const SetBuiltIn = z.object({ permissions: Perms });

/**
 * Roles and permissions, per organisation. Built-in roles start with the
 * defaults in permissions.ts and can be changed (except owner and client);
 * custom roles hold exactly the permissions they are given and are assigned
 * on top of a built-in role (users.custom_role_id).
 *
 * Nobody can hand out access they do not have themselves: anyone but an owner
 * can only grant permissions they hold.
 */
@Controller('roles')
export class RolesController {
  constructor(
    private readonly db: DatabaseService,
    private readonly perms: PermissionsService,
  ) {}

  @Get()
  @Permission('roles.manage')
  list(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const rows = await tx.select().from(R).orderBy(asc(R.name));
      const counts = await tx
        .select({ role: U.role, custom: U.customRoleId, n: sql<number>`count(*)::int` })
        .from(U)
        .where(eq(U.isActive, true))
        .groupBy(U.role, U.customRoleId);
      const byRole = (role: UserRole) => counts.filter((c) => c.role === role && !c.custom).reduce((s, c) => s + c.n, 0);
      const byCustom = (id: string) => counts.filter((c) => c.custom === id).reduce((s, c) => s + c.n, 0);

      const builtIn = (Object.keys(BUILT_IN_NAMES) as UserRole[]).map((role) => {
        const override = rows.find((r) => r.isSystem && r.key === role);
        return {
          role,
          name: BUILT_IN_NAMES[role],
          configurable: CONFIGURABLE_SYSTEM_ROLES.includes(role),
          customised: !!override,
          permissions: override ? cleanPermissions(override.permissions) : defaultPermissions(role),
          defaults: defaultPermissions(role),
          users: byRole(role),
        };
      });
      const custom = rows
        .filter((r) => !r.isSystem)
        .map((r) => ({ id: r.id, key: r.key, name: r.name, description: r.description, permissions: cleanPermissions(r.permissions), users: byCustom(r.id), updatedAt: r.updatedAt }));
      return {
        catalogue: PERMISSIONS.map(({ key, area, label, description }) => ({ key, area, label, description })),
        builtIn,
        custom,
        /** What the caller may hand out (everything, for an owner). */
        grantable: p.role === 'owner' ? null : [...(p.permissions ?? [])].sort(),
      };
    });
  }

  /** Custom roles to pick from when assigning access (Settings › Users). */
  @Get('assignable')
  @Permission('users.manage')
  assignable(@CurrentUser() p: Principal) {
    return this.db.forTenant(p.tenantId, (tx) =>
      tx.select({ id: R.id, name: R.name, description: R.description }).from(R).where(eq(R.isSystem, false)).orderBy(asc(R.name)),
    );
  }

  @Post()
  @Permission('roles.manage')
  async create(@CurrentUser() p: Principal, @Body(new ZodBodyPipe(Create)) body: z.infer<typeof Create>) {
    const permissions = this.checked(p, body.permissions);
    try {
      return await this.db.forTenant(p.tenantId, async (tx) => {
        const [row] = await tx
          .insert(R)
          .values({ tenantId: p.tenantId, key: roleKey(body.name), name: body.name, description: body.description, isSystem: false, permissions })
          .returning();
        await this.audit(tx, p, 'role.created', row!.id, { name: body.name, permissions });
        await this.perms.invalidate(p.tenantId);
        return row;
      });
    } catch (err) {
      if ((err as { cause?: { code?: string } }).cause?.code === '23505') throw new ConflictException('A role with this name already exists');
      throw err;
    }
  }

  @Patch(':id')
  @Permission('roles.manage')
  update(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodBodyPipe(Update)) body: z.infer<typeof Update>) {
    const permissions = body.permissions ? this.checked(p, body.permissions) : undefined;
    return this.db.forTenant(p.tenantId, async (tx) => {
      const role = await this.custom(tx, id);
      // Taking away access you could not grant is also escalation of a kind (removing an owner-made lock), so it is checked too.
      if (permissions) this.checked(p, role.permissions.filter((k) => !permissions.includes(k)));
      const [row] = await tx
        .update(R)
        .set({ ...(body.name ? { name: body.name } : {}), ...(body.description !== undefined ? { description: body.description } : {}), ...(permissions ? { permissions } : {}) })
        .where(eq(R.id, id))
        .returning();
      await this.audit(tx, p, 'role.updated', id, { name: row!.name, from: role.permissions, to: row!.permissions });
      await this.perms.invalidate(p.tenantId);
      return row;
    });
  }

  @Delete(':id')
  @Permission('roles.manage')
  remove(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, async (tx) => {
      const role = await this.custom(tx, id);
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(U).where(eq(U.customRoleId, id))) as [{ n: number }];
      if (n > 0) throw new ConflictException(`${n} ${n === 1 ? 'person has' : 'people have'} this role. Move them to another role first`);
      await tx.delete(R).where(eq(R.id, id));
      await this.audit(tx, p, 'role.deleted', id, { name: role.name });
      await this.perms.invalidate(p.tenantId);
      return { ok: true };
    });
  }

  /** Change what a built-in role may do in this organisation. */
  @Put('built-in/:role')
  @Permission('roles.manage')
  setBuiltIn(@CurrentUser() p: Principal, @Param('role') role: string, @Body(new ZodBodyPipe(SetBuiltIn)) body: z.infer<typeof SetBuiltIn>) {
    const r = this.configurable(role);
    const permissions = this.checked(p, body.permissions);
    return this.db.forTenant(p.tenantId, async (tx) => {
      const before = await this.perms.rolePermissions(p.tenantId, r);
      this.checked(p, before.filter((k) => !permissions.includes(k)));
      if (r === p.role && !p.customRoleId && !permissions.includes('roles.manage') && p.role !== 'owner') {
        throw new BadRequestException('You cannot remove “Manage roles and permissions” from your own role');
      }
      await tx
        .insert(R)
        .values({ tenantId: p.tenantId, key: r, name: BUILT_IN_NAMES[r], isSystem: true, permissions })
        .onConflictDoUpdate({ target: [R.tenantId, R.key], set: { permissions } });
      await this.audit(tx, p, 'role.builtin_changed', null, { role: r, from: before, to: permissions });
      await this.perms.invalidate(p.tenantId);
      return { role: r, permissions };
    });
  }

  /** Put a built-in role back to the defaults. */
  @Delete('built-in/:role')
  @Permission('roles.manage')
  resetBuiltIn(@CurrentUser() p: Principal, @Param('role') role: string) {
    const r = this.configurable(role);
    this.checked(p, defaultPermissions(r));
    return this.db.forTenant(p.tenantId, async (tx) => {
      await tx.delete(R).where(and(eq(R.isSystem, true), eq(R.key, r)));
      await this.audit(tx, p, 'role.builtin_reset', null, { role: r });
      await this.perms.invalidate(p.tenantId);
      return { role: r, permissions: defaultPermissions(r) };
    });
  }

  /** Who holds each custom role (for the role page). */
  @Get(':id/users')
  @Permission('roles.manage')
  users(@CurrentUser() p: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.forTenant(p.tenantId, (tx) =>
      tx
        .select({ id: U.id, fullName: U.fullName, email: U.email, role: U.role, isActive: U.isActive })
        .from(U)
        .where(and(isNotNull(U.customRoleId), eq(U.customRoleId, id)))
        .orderBy(asc(U.fullName)),
    );
  }

  private checked(p: Principal, requested: string[]) {
    const clean = cleanPermissions(requested);
    if (p.role === 'owner') return clean;
    const missing = ungrantable(p.permissions ?? new Set(), clean);
    if (missing.length) throw new ForbiddenException(`You can only grant permissions you hold yourself (${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ', …' : ''})`);
    return clean;
  }

  private configurable(role: string): UserRole {
    if (!CONFIGURABLE_SYSTEM_ROLES.includes(role as UserRole)) throw new BadRequestException('Owner and client permissions are fixed');
    return role as UserRole;
  }

  private async custom(tx: Tx, id: string) {
    const [role] = await tx.select().from(R).where(and(eq(R.id, id), eq(R.isSystem, false)));
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  private audit(tx: Tx, p: Principal, action: string, entityId: string | null, payload: Record<string, unknown>) {
    return appendAudit(tx, { tenantId: p.tenantId, actorUserId: p.userId, action, entityType: 'role', entityId, payload });
  }
}
