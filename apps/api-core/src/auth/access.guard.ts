import { ForbiddenException, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { ModuleId } from '@constructos/db';
import { IS_PUBLIC, REQUIRED_MODULE, REQUIRED_PERMISSION } from './decorators';
import { EntitlementsService } from './entitlements.service';
import { PermissionsService } from './permissions.service';
import { ANY_USER, PERMISSIONS } from './permissions';
import type { Principal } from './auth.types';

const LABEL = new Map(PERMISSIONS.map((p) => [p.key, p.label]));

/**
 * Global guard (runs after JwtAuthGuard). Resolves the caller's permissions
 * from their role (see PermissionsService), then enforces @Permission() and
 * @RequiresModule(). A route without a permission is refused: access is never
 * open by accident.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlements: EntitlementsService,
    private readonly permissions: PermissionsService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const principal = ctx.switchToHttp().getRequest<{ principal: Principal }>().principal;
    const access = await this.permissions.effective(principal.tenantId, principal.userId, principal.role);
    if (!access.active) throw new UnauthorizedException('This account is no longer active');
    principal.role = access.role;
    principal.customRoleId = access.customRoleId;
    principal.permissions = access.permissions;

    const required = this.reflector.getAllAndOverride<string | undefined>(REQUIRED_PERMISSION, targets);
    if (!required) throw new ForbiddenException('This action is not available');
    if (required !== ANY_USER && !access.permissions.has(required)) {
      throw new ForbiddenException(
        principal.role === 'client' ? 'Client accounts can only use the client portal' : `You do not have permission to ${(LABEL.get(required) ?? required).toLowerCase()}`,
      );
    }

    const moduleId = this.reflector.getAllAndOverride<ModuleId | undefined>(REQUIRED_MODULE, targets);
    if (moduleId) {
      const active = await this.entitlements.activeModules(principal.tenantId);
      if (!active.includes(moduleId)) {
        throw new ForbiddenException(`Module ${moduleId} is not active for your organisation`);
      }
    }
    return true;
  }
}
