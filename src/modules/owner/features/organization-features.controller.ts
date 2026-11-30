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
	ApiBadRequestResponse,
	ApiConflictResponse,
	ApiCookieAuth,
	ApiForbiddenResponse,
	ApiNoContentResponse,
	ApiNotFoundResponse,
	ApiOkResponse,
	ApiOperation,
	ApiProperty,
	ApiPropertyOptional,
	ApiTags,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';

import {
	AccessBoundary,
	RequireOrganizationPermission,
} from '../../../common/security/route-access.decorator.js';
import { RequireOwnerCsrf } from '../auth/owner-csrf.decorator.js';
import { OwnerOriginCsrfGuard } from '../auth/owner-origin-csrf.guard.js';
import type { OwnerRequest } from '../auth/owner-request.js';
import { ORGANIZATION_PERMISSION as permission } from '../tenant/organization-permission.constants.js';
import { OrganizationTenantGuard } from '../tenant/organization-tenant.guard.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import { OrganizationFeaturesService } from './organization-features.service.js';

const codePattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

class CreateBranch {
	@ApiProperty({ example: 'Kimihurura', minLength: 1, maxLength: 120 })
	@IsString()
	@Length(1, 120)
	@Matches(/\S/u)
	name!: string;

	@ApiProperty({ example: 'kimihurura', minLength: 1, maxLength: 48 })
	@IsString()
	@Length(1, 48)
	@Matches(codePattern)
	code!: string;
}

class BranchQuery {
	@ApiPropertyOptional({ example: 'kimihurura', maxLength: 48 })
	@IsOptional()
	@IsString()
	@Length(1, 48)
	@Matches(codePattern)
	after?: string;
}

class AuditQuery {
	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	after?: string;
}

class BranchView {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ example: 'Kimihurura' })
	name!: string;

	@ApiProperty({ example: 'kimihurura' })
	code!: string;

	@ApiProperty({ type: String, format: 'date-time', nullable: true })
	archivedAt!: Date | null;
}

class BranchPage {
	@ApiProperty({ type: [BranchView] })
	branches!: BranchView[];

	@ApiProperty({ type: String, nullable: true })
	next!: string | null;

	@ApiProperty()
	canCreate!: boolean;

	@ApiProperty()
	canArchive!: boolean;
}

class MembershipCount {
	@ApiProperty({ enum: ['PENDING', 'ACTIVE', 'SUSPENDED', 'REVOKED'] })
	status!: string;

	@ApiProperty()
	count!: number;
}

class AccessReport {
	@ApiProperty({ type: String, format: 'date-time' })
	windowStart!: Date;

	@ApiProperty({ type: String, format: 'date-time' })
	asOf!: Date;

	@ApiProperty({ type: [MembershipCount] })
	memberships!: MembershipCount[];

	@ApiProperty()
	activeCustomRoles!: number;

	@ApiProperty()
	accessEvents!: number;
}

class AuditEvent {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ type: String, format: 'date-time' })
	occurredAt!: Date;

	@ApiProperty({ example: 'branch_created' })
	action!: string;

	@ApiProperty({ format: 'uuid' })
	actorMembershipId!: string;

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	targetMembershipId!: string | null;

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	targetRoleId!: string | null;

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	targetBranchId!: string | null;
}

class AuditPage {
	@ApiProperty({ type: [AuditEvent] })
	events!: AuditEvent[];

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	next!: string | null;
}

@ApiTags('Organization plan features')
@ApiCookieAuth('owner-session')
@ApiUnauthorizedResponse({ description: 'An active, verified organization session is required.' })
@ApiForbiddenResponse({ description: 'The required permission or plan feature is unavailable.' })
@AccessBoundary('organization')
@UseGuards(OwnerOriginCsrfGuard, OrganizationTenantGuard)
@Controller('owner/organizations')
export class OrganizationFeaturesController {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly features: OrganizationFeaturesService,
	) {}

	@Get('branches')
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(permission.branchesRead)
	@ApiOperation({ summary: 'List branches in the verified organization' })
	@ApiBadRequestResponse({ description: 'The page cursor is malformed.' })
	@ApiOkResponse({ type: BranchPage })
	branches(@Req() request: OwnerRequest, @Query() query: BranchQuery) {
		return this.features.readBranches(this.tenants.fromRequest(request), query.after);
	}

	@Post('branches')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.branchesCreate)
	@ApiOperation({ summary: 'Create a branch with a unique code in the verified organization' })
	@ApiBadRequestResponse({ description: 'The branch details failed validation.' })
	@ApiConflictResponse({ description: 'The branch code is already in use in this organization.' })
	@ApiNoContentResponse()
	create(@Req() request: OwnerRequest, @Body() input: CreateBranch) {
		return this.features.createBranch(
			this.tenants.fromRequest(request),
			input.name.trim(),
			input.code,
		);
	}

	@Post('branches/:id/archive')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(permission.branchesArchive)
	@ApiOperation({ summary: 'Archive a branch and retain its history' })
	@ApiNotFoundResponse({ description: 'The branch is unavailable.' })
	@ApiNoContentResponse()
	archive(@Req() request: OwnerRequest, @Param('id', new ParseUUIDPipe()) id: string) {
		return this.features.archiveBranch(this.tenants.fromRequest(request), id);
	}

	@Get('reports/access')
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(permission.reportsRead)
	@ApiOperation({ summary: 'Read membership, role and 30-day access activity totals' })
	@ApiOkResponse({ type: AccessReport })
	report(@Req() request: OwnerRequest) {
		return this.features.readReport(this.tenants.fromRequest(request));
	}

	@Get('audit-logs')
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(permission.auditExport)
	@ApiOperation({ summary: 'Read exportable organization audit events from the past 90 days' })
	@ApiBadRequestResponse({ description: 'The audit cursor is malformed.' })
	@ApiNotFoundResponse({ description: 'The audit cursor is unavailable.' })
	@ApiOkResponse({ type: AuditPage })
	audit(@Req() request: OwnerRequest, @Query() query: AuditQuery) {
		return this.features.readAudit(this.tenants.fromRequest(request), query.after);
	}
}
