import { Module } from '@nestjs/common';

import { OwnerAuthModule } from '../auth/owner-auth.module.js';
import { OrganizationBusinessAuditService } from '../catalog/organization-business-audit.service.js';
import { OrganizationCatalogController } from '../catalog/organization-catalog.controller.js';
import { OrganizationCatalogService } from '../catalog/organization-catalog.service.js';
import { OrganizationFeaturesController } from '../features/organization-features.controller.js';
import { OrganizationFeaturesService } from '../features/organization-features.service.js';
import { OrganizationInventoryController } from '../inventory/organization-inventory.controller.js';
import { OrganizationInventoryService } from '../inventory/organization-inventory.service.js';
import { OrganizationStockExpiryService } from '../inventory/organization-stock-expiry.service.js';
import { OrganizationStockReportService } from '../inventory/organization-stock-report.service.js';
import { OrganizationRolesController } from '../roles/organization-roles.controller.js';
import { OrganizationRoleWorkspaceService } from '../roles/organization-role-workspace.service.js';
import { TenantSecurityModule } from '../tenant/tenant-security.module.js';
import { OwnerEntitlementsController } from './owner-entitlements.controller.js';
import { OwnerEntitlementsService } from './owner-entitlements.service.js';
import { OwnerPortalController } from './owner-portal.controller.js';

@Module({
	imports: [OwnerAuthModule, TenantSecurityModule],
	controllers: [
		OwnerPortalController,
		OwnerEntitlementsController,
		OrganizationRolesController,
		OrganizationFeaturesController,
		OrganizationCatalogController,
		OrganizationInventoryController,
	],
	providers: [
		OwnerEntitlementsService,
		OrganizationRoleWorkspaceService,
		OrganizationFeaturesService,
		OrganizationCatalogService,
		OrganizationInventoryService,
		OrganizationStockExpiryService,
		OrganizationStockReportService,
		OrganizationBusinessAuditService,
	],
	exports: [OrganizationCatalogService, OrganizationInventoryService],
})
export class OwnerPortalModule {}
