import {
	Body,
	Controller,
	Delete,
	Get,
	Header,
	HttpCode,
	Param,
	ParseUUIDPipe,
	Patch,
	Post,
	Query,
	Req,
	StreamableFile,
	UploadedFile,
	UseGuards,
	UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
	ApiBody,
	ApiConsumes,
	ApiCookieAuth,
	ApiCreatedResponse,
	ApiForbiddenResponse,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiProduces,
	ApiTags,
	ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';

import { ensureRequestId } from '../../../common/logging/request-observation.js';
import {
	AccessBoundary,
	RequireOrganizationPermission,
	TenantIdentityRead,
} from '../../../common/security/route-access.decorator.js';
import { MAX_TEAM_PHOTO_BYTES } from '../../../infrastructure/media/cloudinary-team-photos.service.js';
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
	CreateTeamEmployeeDto,
	InviteTeammateDto,
	TeamInvitationDto,
	TeamInvitationsDto,
	TeamMembersDto,
	TeamPageQuery,
	UpdateTeamEmployeeDto,
	UpdateTeamProfileDto,
} from './organization-team.dto.js';
import { OrganizationTeamInvitationsService } from './organization-team-invitations.service.js';
import {
	OrganizationTeamProfileService,
	type TeamPhotoFile,
} from './organization-team-profile.service.js';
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
		private readonly profiles: OrganizationTeamProfileService,
		private readonly management: OrganizationAccessManagementService,
	) {}

	@Get('members')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
	@ApiOperation({ summary: 'List organization members using a bounded cursor' })
	@ApiOkResponse({ type: TeamMembersDto })
	listMembers(@Req() request: OwnerRequest, @Query() query: TeamPageQuery) {
		return this.team.list(this.access.fromRequest(request), query.after);
	}

	@Post('employees')
	@Header('Cache-Control', 'no-store')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesSystem)
	@ApiOperation({ summary: 'Save an employee without granting portal access' })
	@ApiNoContentResponse()
	addEmployee(@Req() request: OwnerRequest, @Body() input: CreateTeamEmployeeDto): Promise<void> {
		return this.team.addEmployee(this.access.fromRequest(request), input);
	}

	@Patch('employees/:employeeId')
	@Header('Cache-Control', 'no-store')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesSystem)
	@ApiOperation({ summary: 'Update a directory-only employee’s name and phone number' })
	@ApiNoContentResponse()
	updateEmployee(
		@Req() request: OwnerRequest,
		@Param('employeeId', new ParseUUIDPipe()) id: string,
		@Body() input: UpdateTeamEmployeeDto,
	): Promise<void> {
		return this.team.updateEmployee(this.access.fromRequest(request), id, input);
	}

	@Delete('employees/:employeeId')
	@Header('Cache-Control', 'no-store')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesSystem)
	@ApiOperation({ summary: 'Remove a directory-only employee' })
	@ApiNoContentResponse()
	removeEmployee(
		@Req() request: OwnerRequest,
		@Param('employeeId', new ParseUUIDPipe()) id: string,
	): Promise<void> {
		return this.team.removeEmployee(this.access.fromRequest(request), id);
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

	@Patch('members/:memberId/profile')
	@Header('Cache-Control', 'no-store')
	@HttpCode(204)
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesSystem)
	@Throttle({ default: { limit: 10, ttl: 60_000 } })
	@UseInterceptors(
		FileInterceptor('photo', {
			limits: { fileSize: MAX_TEAM_PHOTO_BYTES, files: 1, fields: 4, fieldSize: 640 },
		}),
	)
	@ApiConsumes('multipart/form-data')
	@ApiBody({
		schema: {
			type: 'object',
			required: ['expectedVersion', 'phoneNumber'],
			properties: {
				expectedVersion: { type: 'string' },
				displayName: { type: 'string', minLength: 1, maxLength: 160 },
				phoneNumber: { type: 'string', description: 'International format, or empty to clear.' },
				removePhoto: { type: 'string', enum: ['true', 'false'] },
				photo: { type: 'string', format: 'binary' },
			},
		},
	})
	@ApiOperation({ summary: 'Update an eligible team member’s name, phone number and photo' })
	@ApiNoContentResponse()
	updateProfile(
		@Req() request: OwnerRequest,
		@Param('memberId', new ParseUUIDPipe()) membershipId: string,
		@Body() input: UpdateTeamProfileDto,
		@UploadedFile() photo?: TeamPhotoFile,
	): Promise<void> {
		return this.profiles.update(this.access.fromRequest(request), membershipId, input, photo);
	}

	@Get('members/:memberId/photo')
	@Header('Cache-Control', 'private, no-store')
	@TenantIdentityRead()
	@ApiProduces('image/jpeg')
	@ApiOkResponse({ schema: { type: 'string', format: 'binary' } })
	@ApiOperation({ summary: 'Read a team profile photo through the verified tenant session' })
	async memberPhoto(
		@Req() request: OwnerRequest,
		@Param('memberId', new ParseUUIDPipe()) membershipId: string,
	): Promise<StreamableFile> {
		const photo = await this.profiles.download(this.access.fromRequest(request), membershipId);
		return new StreamableFile(photo, { type: 'image/jpeg', length: photo.length });
	}

	@Get('invitations')
	@Header('Cache-Control', 'no-store')
	@TenantIdentityRead()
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
