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
	UseGuards,
} from '@nestjs/common';
import {
	ApiCookieAuth,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiTags,
} from '@nestjs/swagger';

import {
	AccessBoundary,
	RequireOrganizationPermission,
} from '../../../common/security/route-access.decorator.js';
import { RequireOwnerCsrf } from '../auth/owner-csrf.decorator.js';
import { OwnerOriginCsrfGuard } from '../auth/owner-origin-csrf.guard.js';
import type { OwnerRequest } from '../auth/owner-request.js';
import { OrganizationAccessManagementService } from '../tenant/organization-access-management.service.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { OrganizationTenantGuard } from '../tenant/organization-tenant.guard.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import {
	CreateOrganizationRoleDto,
	OrganizationRoleDto,
	RoleAssignmentDto,
	RoleVersionDto,
	RoleWorkspaceDto,
	RoleWorkspaceQuery,
	UpdateOrganizationRoleDto,
	UpdateRolePermissionsDto,
} from './organization-role-contracts.js';
import { OrganizationRoleWorkspaceService } from './organization-role-workspace.service.js';

@ApiTags('Organization roles')
@ApiCookieAuth('owner-session')
@AccessBoundary('organization')
@UseGuards(OwnerOriginCsrfGuard, OrganizationTenantGuard)
@Controller('owner/organizations/roles')
export class OrganizationRolesController {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly workspace: OrganizationRoleWorkspaceService,
		private readonly roles: OrganizationAccessManagementService,
	) {}

	@Get()
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesRead)
	@ApiOperation({ summary: 'List scoped roles and eligible assignment targets' })
	@ApiOkResponse({ type: RoleWorkspaceDto })
	read(@Req() request: OwnerRequest, @Query() query: RoleWorkspaceQuery) {
		return this.workspace.read(this.tenants.fromRequest(request), query);
	}

	@Get(':roleId')
	@Header('Cache-Control', 'no-store')
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesRead)
	@ApiOperation({ summary: 'Read a role in the signed-in organization' })
	@ApiOkResponse({ type: OrganizationRoleDto })
	readRole(@Req() request: OwnerRequest, @Param('roleId', new ParseUUIDPipe()) roleId: string) {
		return this.workspace.readRole(this.tenants.fromRequest(request), roleId);
	}

	@Post()
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesCreate)
	@ApiOperation({ summary: 'Create an organization custom role' })
	@ApiNoContentResponse()
	async create(
		@Req() request: OwnerRequest,
		@Body() input: CreateOrganizationRoleDto,
	): Promise<void> {
		await this.roles.createCustomRole(this.tenants.fromRequest(request), {
			key: input.key,
			name: input.name,
			description: input.description,
			permissionKeys: input.permissionKeys ?? [],
		});
	}

	@Patch(':roleId')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesUpdate)
	@ApiOperation({ summary: 'Update a custom role name and description' })
	@ApiNoContentResponse()
	updateDetails(
		@Req() request: OwnerRequest,
		@Param('roleId', new ParseUUIDPipe()) roleId: string,
		@Body() input: UpdateOrganizationRoleDto,
	): Promise<void> {
		return this.roles.updateCustomRoleDetails(
			this.tenants.fromRequest(request),
			roleId,
			input.expectedVersion,
			input,
		);
	}

	@Delete(':roleId')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesUpdate)
	@ApiOperation({ summary: 'Remove a custom role from use and retain its audit history' })
	@ApiNoContentResponse()
	remove(
		@Req() request: OwnerRequest,
		@Param('roleId', new ParseUUIDPipe()) roleId: string,
		@Body() input: RoleVersionDto,
	): Promise<void> {
		return this.disable(request, roleId, input);
	}

	@Patch(':roleId/permissions')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesUpdate)
	@ApiOperation({ summary: 'Replace the permissions of an active custom role' })
	@ApiNoContentResponse()
	update(
		@Req() request: OwnerRequest,
		@Param('roleId', new ParseUUIDPipe()) roleId: string,
		@Body() input: UpdateRolePermissionsDto,
	): Promise<void> {
		return this.roles.replaceCustomRolePermissions(
			this.tenants.fromRequest(request),
			roleId,
			input.expectedVersion,
			input.permissionKeys,
		);
	}

	@Post(':roleId/disable')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesUpdate)
	@ApiOperation({ summary: 'Disable a custom role and revoke affected sessions' })
	@ApiNoContentResponse()
	disable(
		@Req() request: OwnerRequest,
		@Param('roleId', new ParseUUIDPipe()) roleId: string,
		@Body() input: RoleVersionDto,
	): Promise<void> {
		return this.roles.disableCustomRole(
			this.tenants.fromRequest(request),
			roleId,
			input.expectedVersion,
		);
	}

	@Post(':roleId/assignments')
	@HttpCode(204)
	@Header('Cache-Control', 'no-store')
	@RequireOwnerCsrf()
	@RequireOrganizationPermission(ORGANIZATION_PERMISSION.rolesAssign)
	@ApiOperation({ summary: 'Assign or revoke a custom role for an eligible teammate' })
	@ApiNoContentResponse()
	assign(
		@Req() request: OwnerRequest,
		@Param('roleId', new ParseUUIDPipe()) roleId: string,
		@Body() input: RoleAssignmentDto,
	): Promise<void> {
		return this.roles.changeAssignment(this.tenants.fromRequest(request), {
			roleId,
			membershipId: input.membershipId,
			expectedMembershipVersion: input.expectedMembershipVersion,
			expectedRoleVersion: input.expectedRoleVersion,
			assign: input.assign,
		});
	}
}
