import { Module } from '@nestjs/common';

import { OwnerAuthModule } from '../auth/owner-auth.module.js';
import { OrganizationRolesController } from '../roles/organization-roles.controller.js';
import { OrganizationRoleWorkspaceService } from '../roles/organization-role-workspace.service.js';
import { TenantSecurityModule } from '../tenant/tenant-security.module.js';
import { OwnerEntitlementsController } from './owner-entitlements.controller.js';
import { OwnerEntitlementsService } from './owner-entitlements.service.js';
import { OwnerPortalController } from './owner-portal.controller.js';

@Module({
	imports: [OwnerAuthModule, TenantSecurityModule],
	controllers: [OwnerPortalController, OwnerEntitlementsController, OrganizationRolesController],
	providers: [OwnerEntitlementsService, OrganizationRoleWorkspaceService],
})
export class OwnerPortalModule {}
