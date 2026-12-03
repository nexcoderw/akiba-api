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
	ApiConflictResponse,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiTags,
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
	PostStockMovement,
	StockAlertPage,
	StockAlertQuery,
	StockDetail,
	StockProductPage,
	StockProductQuery,
	StockQuery,
	StockThresholdInput,
} from './organization-inventory.dto.js';
import { OrganizationInventoryService } from './organization-inventory.service.js';
import {
	StockReconciliation,
	StockReconciliationQuery,
	StockReport,
	StockReportQuery,
} from './organization-stock-report.dto.js';
import { OrganizationStockReportService } from './organization-stock-report.service.js';

@ApiTags('Organization inventory')
@ApiCookieAuth('owner-session')
@AccessBoundary('organization')
@UseGuards(OwnerOriginCsrfGuard, OrganizationTenantGuard)
@Controller('owner/organizations/inventory')
export class OrganizationInventoryController {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly inventory: OrganizationInventoryService,
		private readonly stockReports: OrganizationStockReportService,
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@ApiOperation({ summary: 'Find active products by name or SKU for inventory' })
	@ApiOkResponse({ type: StockProductPage })
	list(@Req() request: OwnerRequest, @Query() query: StockProductQuery): Promise<StockProductPage> {
		return this.inventory.list(this.tenants.fromRequest(request), query);
	}

	@Get('alerts')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@ApiOperation({ summary: 'List branches with low stock or dated stock requiring attention' })
	@ApiOkResponse({ type: StockAlertPage })
	alerts(@Req() request: OwnerRequest, @Query() query: StockAlertQuery): Promise<StockAlertPage> {
		return this.inventory.alerts(this.tenants.fromRequest(request), query);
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

	@Get(':productId/report')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@Throttle({ default: { limit: 20, ttl: 60_000 } })
	@ApiOperation({
		summary: 'Summarize movement and waste for a product, branch, and Kigali date range',
	})
	@ApiOkResponse({ type: StockReport })
	report(
		@Req() request: OwnerRequest,
		@Param('productId', new ParseUUIDPipe({ version: '4' })) productId: string,
		@Query() query: StockReportQuery,
	): Promise<StockReport> {
		return this.stockReports.report(this.tenants.fromRequest(request), productId, query);
	}

	@Get(':productId/reconciliation')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@Throttle({ default: { limit: 20, ttl: 60_000 } })
	@ApiOperation({ summary: 'Compare a branch balance and expiry lots with the stock ledger' })
	@ApiOkResponse({ type: StockReconciliation })
	reconcile(
		@Req() request: OwnerRequest,
		@Param('productId', new ParseUUIDPipe({ version: '4' })) productId: string,
		@Query() query: StockReconciliationQuery,
	): Promise<StockReconciliation> {
		return this.stockReports.reconcile(this.tenants.fromRequest(request), productId, query);
	}

	@Post(':productId/movements')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.stockManage)
	@ApiOperation({ summary: 'Post an audited stock receipt, issue, transfer, or waste movement' })
	@ApiNoContentResponse()
	@ApiConflictResponse({ description: 'Stock, branch, product, or operation key conflict.' })
	post(
		@Req() request: OwnerRequest,
		@Param('productId', new ParseUUIDPipe({ version: '4' })) productId: string,
		@Body() input: PostStockMovement,
	): Promise<void> {
		return this.inventory.post(this.tenants.fromRequest(request), productId, input);
	}

	@Patch(':productId/threshold')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.stockManage)
	@ApiOperation({ summary: 'Set or clear the low-stock threshold for a product and branch' })
	@ApiNoContentResponse()
	setThreshold(
		@Req() request: OwnerRequest,
		@Param('productId', new ParseUUIDPipe({ version: '4' })) productId: string,
		@Body() input: StockThresholdInput,
	): Promise<void> {
		return this.inventory.setThreshold(this.tenants.fromRequest(request), productId, input);
	}
}
