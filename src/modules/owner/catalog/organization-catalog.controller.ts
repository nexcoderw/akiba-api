import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	Query,
	Req,
	UseGuards,
} from '@nestjs/common';
import {
	ApiCookieAuth,
	ApiForbiddenResponse,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiTags,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import {
	AccessBoundary,
	RequireOrganizationPermission,
	TenantIdentityRead,
} from '../../../common/security/route-access.decorator.js';
import { RequireOwnerCsrf } from '../auth/owner-csrf.decorator.js';
import { OwnerOriginCsrfGuard } from '../auth/owner-origin-csrf.guard.js';
import type { OwnerRequest } from '../auth/owner-request.js';
import { ORGANIZATION_PERMISSION as permission } from '../tenant/organization-permission.constants.js';
import { OrganizationTenantGuard } from '../tenant/organization-tenant.guard.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import {
	BusinessAuditPage,
	BusinessAuditQuery,
	CatalogItemInput,
	CatalogItemUpdate,
	CatalogPage,
	CatalogPageQuery,
	CatalogVersion,
} from './organization-catalog.dto.js';
import { OrganizationCatalogService } from './organization-catalog.service.js';

@ApiTags('Organization catalog')
@ApiCookieAuth('owner-session')
@ApiUnauthorizedResponse({ description: 'A verified organization session is required.' })
@ApiForbiddenResponse({ description: 'The organization permission is required.' })
@AccessBoundary('organization')
@UseGuards(OwnerOriginCsrfGuard, OrganizationTenantGuard)
@Controller('owner/organizations')
export class OrganizationCatalogController {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly catalog: OrganizationCatalogService,
	) {}

	@Get('catalog')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@ApiOperation({ summary: 'List products and services in the verified organization' })
	@ApiOkResponse({ type: CatalogPage })
	list(@Req() request: OwnerRequest, @Query() query: CatalogPageQuery) {
		return this.catalog.list(this.tenants.fromRequest(request), query);
	}

	@Post('catalog')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.catalogManage)
	@Throttle({ default: { limit: 30, ttl: 60_000 } })
	@ApiOperation({ summary: 'Create an audited catalog item' })
	@ApiNoContentResponse()
	create(@Req() request: OwnerRequest, @Body() input: CatalogItemInput) {
		return this.catalog.create(this.tenants.fromRequest(request), input);
	}

	@Patch('catalog/:id')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.catalogManage)
	@ApiOperation({ summary: 'Edit a catalog item with its current version' })
	@ApiNoContentResponse()
	update(
		@Req() request: OwnerRequest,
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() input: CatalogItemUpdate,
	) {
		return this.catalog.update(this.tenants.fromRequest(request), id, input);
	}

	@Post('catalog/:id/archive')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.catalogManage)
	@ApiOperation({ summary: 'Archive an item and retain its audit history' })
	@ApiNoContentResponse()
	archive(
		@Req() request: OwnerRequest,
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() input: CatalogVersion,
	) {
		return this.catalog.archive(this.tenants.fromRequest(request), id, input.expectedVersion);
	}

	@Get('audit-logs/business')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@ApiOperation({ summary: 'Read actor-attributed business activity in the verified organization' })
	@ApiOkResponse({ type: BusinessAuditPage })
	businessActivity(@Req() request: OwnerRequest, @Query() query: BusinessAuditQuery) {
		return this.catalog.businessActivity(this.tenants.fromRequest(request), query);
	}
}
