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
	ApiCreatedResponse,
	ApiOkResponse,
	ApiOperation,
	ApiProperty,
	ApiQuery,
	ApiTags,
} from '@nestjs/swagger';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import { AccessBoundary } from '../../../common/security/route-access.decorator.js';
import { RequirePlatformCsrf } from '../auth/platform-csrf.decorator.js';
import { PlatformOriginCsrfGuard } from '../auth/platform-origin-csrf.guard.js';
import { PLATFORM_PERMISSION } from '../auth/platform-permission.constants.js';
import { PlatformPermissionGuard } from '../auth/platform-permission.guard.js';
import { RequirePlatformPermissions } from '../auth/platform-permissions.decorator.js';
import type { PlatformRequest } from '../auth/platform-request.js';
import { PlatformSessionGuard } from '../auth/platform-session.guard.js';
import { PlatformSubscriptionsService } from './platform-subscriptions.service.js';
import {
	AssignSubscriptionDto,
	CreateSubscriptionPlanDto,
	CreateSubscriptionVersionDto,
	SubscriptionCatalogDto,
	SubscriptionHistoryDto,
	SubscriptionImpactDto,
	SubscriptionRevisionDto,
	SubscriptionVersionDto,
	UpdateSubscriptionDraftDto,
} from './subscription-contracts.js';

class SubscriptionAssignmentCreatedDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;
}

@ApiTags('Platform subscriptions')
@ApiCookieAuth('platform-session')
@AccessBoundary('platform')
@UseGuards(PlatformSessionGuard, PlatformOriginCsrfGuard, PlatformPermissionGuard)
@Controller('platform/subscriptions')
export class PlatformSubscriptionsController {
	constructor(private readonly subscriptions: PlatformSubscriptionsService) {}

	@Get('plans')
	@Header('Cache-Control', 'no-store')
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsRead)
	@ApiOperation({ summary: 'List plan versions and the available feature catalog' })
	@ApiQuery({ name: 'page', required: false, type: Number })
	@ApiQuery({ name: 'published', required: false, enum: ['true'] })
	@ApiOkResponse({ type: SubscriptionCatalogDto })
	catalog(@Query('page') page: unknown, @Query('published') published: unknown) {
		if (published !== undefined && published !== 'true')
			throw new ApiProblemException('VALIDATION_FAILED');
		return this.subscriptions.catalog(pageNumber(page), published === 'true');
	}

	@Post('plans')
	@Header('Cache-Control', 'no-store')
	@RequirePlatformCsrf()
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsManage)
	@ApiOperation({ summary: 'Create a plan with its first draft' })
	@ApiCreatedResponse({ type: SubscriptionVersionDto })
	create(@Body() input: CreateSubscriptionPlanDto, @Req() request: PlatformRequest) {
		return this.subscriptions.createPlan(input, actor(request));
	}

	@Post('plans/:id/versions')
	@Header('Cache-Control', 'no-store')
	@RequirePlatformCsrf()
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsManage)
	@ApiOperation({ summary: 'Start a draft based on the latest published plan version' })
	@ApiCreatedResponse({ type: SubscriptionVersionDto })
	createVersion(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() input: CreateSubscriptionVersionDto,
		@Req() request: PlatformRequest,
	) {
		return this.subscriptions.createVersion(id, input, actor(request));
	}

	@Patch('versions/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePlatformCsrf()
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsManage)
	@ApiOperation({ summary: 'Save changes to the current draft revision' })
	@ApiOkResponse({ type: SubscriptionVersionDto })
	save(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() input: UpdateSubscriptionDraftDto,
		@Req() request: PlatformRequest,
	) {
		return this.subscriptions.saveDraft(id, input, actor(request));
	}

	@Post('versions/:id/publish')
	@Header('Cache-Control', 'no-store')
	@HttpCode(200)
	@RequirePlatformCsrf()
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsManage)
	@ApiOperation({ summary: 'Publish the current draft as an immutable plan version' })
	@ApiOkResponse({ type: SubscriptionVersionDto })
	publish(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() input: SubscriptionRevisionDto,
		@Req() request: PlatformRequest,
	) {
		return this.subscriptions.publish(id, input.expectedRevision, actor(request));
	}

	@Get('organizations/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsRead)
	@ApiOperation({ summary: 'Read an organization’s effective subscription and assignment history' })
	@ApiQuery({ name: 'page', required: false, type: Number })
	@ApiOkResponse({ type: SubscriptionHistoryDto })
	history(@Param('id', new ParseUUIDPipe()) id: string, @Query('page') page: unknown) {
		return this.subscriptions.history(id, pageNumber(page));
	}

	@Post('organizations/:id/impact')
	@Header('Cache-Control', 'no-store')
	@HttpCode(200)
	@RequirePlatformCsrf()
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsManage)
	@ApiOperation({ summary: 'Preview teammate access affected by a plan change or expiry' })
	@ApiOkResponse({ type: SubscriptionImpactDto })
	previewAssignment(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() input: AssignSubscriptionDto,
	) {
		return this.subscriptions.previewAssignment(id, input);
	}

	@Post('organizations/:id')
	@Header('Cache-Control', 'no-store')
	@RequirePlatformCsrf()
	@RequirePlatformPermissions(PLATFORM_PERMISSION.subscriptionsManage)
	@ApiOperation({ summary: 'Assign or schedule a published plan for an organization' })
	@ApiCreatedResponse({ type: SubscriptionAssignmentCreatedDto })
	assign(
		@Param('id', new ParseUUIDPipe()) id: string,
		@Body() input: AssignSubscriptionDto,
		@Req() request: PlatformRequest,
	) {
		return this.subscriptions.assign(id, input, actor(request));
	}
}

function actor(request: PlatformRequest) {
	const principal = request.platformPrincipal;
	if (!principal) throw new ApiProblemException('UNAUTHENTICATED');
	return { platformStaffId: principal.platformStaffId, requestId: request.requestId };
}

function pageNumber(value: unknown): number {
	if (value === undefined) return 1;
	if (typeof value !== 'string' || !/^[1-9]\d{0,3}$/u.test(value))
		throw new ApiProblemException('VALIDATION_FAILED');
	return Number(value);
}
