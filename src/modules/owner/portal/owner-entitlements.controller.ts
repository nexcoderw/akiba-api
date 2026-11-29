import { Controller, Get, Header, Req, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import {
	AccessBoundary,
	RequireOrganizationPermission,
} from '../../../common/security/route-access.decorator.js';
import { SubscriptionEntitlementsDto } from './dto/subscription-entitlements.dto.js';
import { OwnerOriginCsrfGuard } from '../auth/owner-origin-csrf.guard.js';
import type { OwnerRequest } from '../auth/owner-request.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { OrganizationTenantGuard } from '../tenant/organization-tenant.guard.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import { OwnerEntitlementsService } from './owner-entitlements.service.js';

@ApiTags('Organization Portal')
@ApiCookieAuth('owner-session')
@AccessBoundary('organization')
@Controller('owner/organizations')
@UseGuards(OwnerOriginCsrfGuard, OrganizationTenantGuard)
export class OwnerEntitlementsController {
	constructor(
		private readonly access: TenantAuthorizationService,
		private readonly entitlements: OwnerEntitlementsService,
	) {}

	@Get('entitlements')
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.dashboardRead)
	@ApiOperation({
		summary: 'Read the effective subscription features for the signed-in organization',
	})
	@ApiOkResponse({ type: SubscriptionEntitlementsDto })
	read(@Req() request: OwnerRequest): Promise<SubscriptionEntitlementsDto> {
		return this.entitlements.read(this.access.fromRequest(request));
	}
}
