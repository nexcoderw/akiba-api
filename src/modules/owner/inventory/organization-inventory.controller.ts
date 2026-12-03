import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	Param,
	ParseUUIDPipe,
	Post,
	Query,
	Req,
	UseGuards,
} from '@nestjs/common';
import {
	ApiCookieAuth,
	ApiConflictResponse,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiTags,
} from '@nestjs/swagger';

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
	PostStockMovement,
	StockDetail,
	StockProductPage,
	StockProductQuery,
	StockQuery,
} from './organization-inventory.dto.js';
import { OrganizationInventoryService } from './organization-inventory.service.js';

@ApiTags('Organization inventory')
@ApiCookieAuth('owner-session')
@AccessBoundary('organization')
@UseGuards(OwnerOriginCsrfGuard, OrganizationTenantGuard)
@Controller('owner/organizations/inventory')
export class OrganizationInventoryController {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly inventory: OrganizationInventoryService,
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@ApiOperation({ summary: 'Find active products by name or SKU for inventory' })
	@ApiOkResponse({ type: StockProductPage })
	list(@Req() request: OwnerRequest, @Query() query: StockProductQuery): Promise<StockProductPage> {
		return this.inventory.list(this.tenants.fromRequest(request), query);
	}

	@Get(':productId')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@ApiOperation({
		summary: 'Read stock balances and movement history for one organization product',
	})
	@ApiOkResponse({ type: StockDetail })
	read(
		@Req() request: OwnerRequest,
		@Param('productId', new ParseUUIDPipe({ version: '4' })) productId: string,
		@Query() query: StockQuery,
	): Promise<StockDetail> {
		return this.inventory.read(this.tenants.fromRequest(request), productId, query);
	}

	@Post(':productId/movements')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.stockManage)
	@ApiOperation({ summary: 'Post an audited stock receipt, issue, or transfer' })
	@ApiNoContentResponse()
	@ApiConflictResponse({ description: 'Stock, branch, product, or operation key conflict.' })
	post(
		@Req() request: OwnerRequest,
		@Param('productId', new ParseUUIDPipe({ version: '4' })) productId: string,
		@Body() input: PostStockMovement,
	): Promise<void> {
		return this.inventory.post(this.tenants.fromRequest(request), productId, input);
	}
}
