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
	ApiForbiddenResponse,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiTags,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { ensureRequestId } from '../../../common/logging/request-observation.js';
import {
	AccessBoundary,
	RequireOrganizationPermission,
} from '../../../common/security/route-access.decorator.js';
import { OrganizationRoutingService } from '../auth/organization-routing.service.js';
import { RequireOwnerCsrf } from '../auth/owner-csrf.decorator.js';
import { OwnerOriginCsrfGuard } from '../auth/owner-origin-csrf.guard.js';
import type { OwnerRequest } from '../auth/owner-request.js';
import { OrganizationAccessManagementService } from '../tenant/organization-access-management.service.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { OrganizationTenantGuard } from '../tenant/organization-tenant.guard.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import {
	AcceptTeamInvitationDto,
	ChangeTeamMembershipDto,
	InviteTeammateDto,
	TeamInvitationDto,
	TeamInvitationsDto,
	TeamMembersDto,
	TeamPageQuery,
} from './organization-team.dto.js';
import { OrganizationTeamInvitationsService } from './organization-team-invitations.service.js';
import { OrganizationTeamService } from './organization-team.service.js';

@ApiTags('Organization team')
@ApiCookieAuth('owner-session')
@ApiUnauthorizedResponse({ description: 'An active, verified organization session is required.' })
@ApiForbiddenResponse({ description: 'The request failed an organization access check.' })
@AccessBoundary('organization')
@UseGuards(OwnerOriginCsrfGuard, OrganizationTenantGuard)
@Controller('owner/organizations/team')
export class OrganizationTeamController {
	constructor(
		private readonly access: TenantAuthorizationService,
		private readonly routing: OrganizationRoutingService,
		private readonly team: OrganizationTeamService,
		private readonly invitations: OrganizationTeamInvitationsService,
		private readonly management: OrganizationAccessManagementService,
	) {}

	@Get('members')
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.membersRead)
	@ApiOperation({ summary: 'List organization members using a bounded cursor' })
	@ApiOkResponse({ type: TeamMembersDto })
	listMembers(@Req() request: OwnerRequest, @Query() query: TeamPageQuery) {
		return this.team.list(this.access.fromRequest(request), query.after);
	}

	@Patch('members/:memberId/status')
	@Header('Cache-Control', 'no-store')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.membersManage)
	@ApiOperation({ summary: 'Suspend, reactivate, or revoke an eligible teammate' })
	@ApiNoContentResponse()
	changeMemberStatus(
		@Req() request: OwnerRequest,
		@Param('memberId', new ParseUUIDPipe()) membershipId: string,
		@Body() input: ChangeTeamMembershipDto,
	): Promise<void> {
		return this.management.changeMembershipStatus(this.access.fromRequest(request), {
			membershipId,
			expectedVersion: input.expectedVersion,
			status: input.status,
		});
	}

	@Get('invitations')
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesSystem)
	@ApiOperation({ summary: 'List the organization’s team invitations' })
	@ApiOkResponse({ type: TeamInvitationsDto })
	listInvitations(@Req() request: OwnerRequest, @Query() query: TeamPageQuery) {
		return this.invitations.list(this.access.fromRequest(request), query.after);
	}

	@Post('invitations')
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@Throttle({ default: { limit: 6, ttl: 60_000 } })
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesSystem)
	@ApiOperation({ summary: 'Invite a teammate with an active custom role' })
	@ApiCreatedResponse({ type: TeamInvitationDto })
	invite(@Req() request: OwnerRequest, @Body() input: InviteTeammateDto) {
		return this.invitations.issue(
			this.access.fromRequest(request),
			input,
			this.routing.portal(request).origin,
		);
	}

	@Post('invitations/:invitationId/revoke')
	@Header('Cache-Control', 'no-store')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesSystem)
	@ApiOperation({ summary: 'Revoke an outstanding team invitation' })
	@ApiNoContentResponse()
	revoke(
		@Req() request: OwnerRequest,
		@Param('invitationId', new ParseUUIDPipe()) invitationId: string,
	): Promise<void> {
		return this.invitations.revoke(this.access.fromRequest(request), invitationId);
	}
}

@ApiTags('Organization team')
@AccessBoundary('public')
@UseGuards(OwnerOriginCsrfGuard)
@Controller('team-enrollment')
export class TeamEnrollmentController {
	constructor(
		private readonly routing: OrganizationRoutingService,
		private readonly invitations: OrganizationTeamInvitationsService,
	) {}

	@Post('accept')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@Throttle({ default: { limit: 5, ttl: 60_000 } })
	@ApiOperation({ summary: 'Redeem a single-use team invitation and set an initial password' })
	@ApiNoContentResponse()
	accept(@Req() request: OwnerRequest, @Body() input: AcceptTeamInvitationDto): Promise<void> {
		return this.invitations.accept(
			input,
			this.routing.portal(request).origin,
			ensureRequestId(request),
		);
	}
}
