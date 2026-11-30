import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TenantTransactionService, type Prisma } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import type { EnvironmentVariables } from '../../../config/environment.types.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import {
	isOrganizationPermission,
	isProtectedOrganizationOwner,
	ORGANIZATION_PERMISSION,
	OWNER_ONLY_ORGANIZATION_PERMISSIONS,
	type OrganizationPermission,
} from '../tenant/organization-permission.constants.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import type {
	OrganizationRoleDto,
	RoleWorkspaceDto,
	RoleWorkspaceQuery,
} from './organization-role-contracts.js';

const PAGE_SIZE = 25;

@Injectable()
export class OrganizationRoleWorkspaceService {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly transactions: TenantTransactionService,
		private readonly config: ConfigService<EnvironmentVariables, true>,
	) {}

	writesEnabled(): boolean {
		return this.config.get('ORGANIZATION_ROLES_WRITES_ENABLED', { infer: true });
	}

	read(context: TenantSecurityContext, query: RoleWorkspaceQuery): Promise<RoleWorkspaceDto> {
		this.tenants.assert(context);
		return this.transactions.run({ organizationId: context.organizationId }, async (tx) => {
			const grants = await this.readGrants(tx, context);
			const writesEnabled = this.writesEnabled();
			const roleSelect = this.roleSelect(context);
			const roleRows = await tx.organizationRole.findMany({
				where: {
					organizationId: context.organizationId,
					id: query.rolesAfter ? { gt: query.rolesAfter } : undefined,
				},
				select: roleSelect,
				orderBy: { id: 'asc' },
				take: PAGE_SIZE + 1,
			});
			const selected = query.roleId
				? await tx.organizationRole.findFirst({
						where: this.tenants.resourceWhere(context, query.roleId),
						select: roleSelect,
					})
				: null;
			if (query.roleId && !selected) throw new ApiProblemException('RESOURCE_NOT_FOUND');
			const roles = roleRows.slice(0, PAGE_SIZE).map((row) => toRole(row, grants, writesEnabled));
			const selectedRole = selected ? toRole(selected, grants, writesEnabled) : null;
			const members = selectedRole?.assignable
				? await this.members(tx, context, selectedRole.id, query.membersAfter)
				: [];
			return {
				roles,
				selectedRole,
				rolesNext: roleRows.length > PAGE_SIZE ? (roles.at(-1)?.id ?? null) : null,
				members: members.slice(0, PAGE_SIZE).map((member) => ({
					id: member.id,
					name: member.user.displayName,
					version: member.authorizationVersion,
					assigned: member.roles.length !== 0,
				})),
				membersNext: members.length > PAGE_SIZE ? (members[PAGE_SIZE - 1]?.id ?? null) : null,
				delegableKeys: [...grants].filter((key) => !OWNER_ONLY_ORGANIZATION_PERMISSIONS.has(key)),
				canCreate: writesEnabled && grants.has(ORGANIZATION_PERMISSION.rolesCreate),
				writesEnabled,
			};
		});
	}

	readRole(context: TenantSecurityContext, roleId: string): Promise<OrganizationRoleDto> {
		this.tenants.assert(context);
		return this.transactions.run({ organizationId: context.organizationId }, async (tx) => {
			const grants = await this.readGrants(tx, context);
			const role = await tx.organizationRole.findFirst({
				where: this.tenants.resourceWhere(context, roleId),
				select: this.roleSelect(context),
			});
			if (!role) throw new ApiProblemException('RESOURCE_NOT_FOUND');
			return toRole(role, grants, this.writesEnabled());
		});
	}

	private async readGrants(tx: Prisma.TransactionClient, context: TenantSecurityContext) {
		const entitled = await this.authorization.hasRolesEntitlement(tx, context);
		const grants = await this.authorization.effectiveInTransaction(tx, context, entitled);
		if (!grants.has(ORGANIZATION_PERMISSION.rolesRead))
			throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
		if (!entitled) throw new ApiProblemException('ORGANIZATION_ROLES_NOT_ENTITLED');
		return grants;
	}

	private roleSelect(context: TenantSecurityContext) {
		return {
			id: true,
			key: true,
			name: true,
			description: true,
			isSystem: true,
			isActive: true,
			authorizationVersion: true,
			permissions: { select: { organizationPermission: { select: { key: true } } } },
			memberships: {
				where: { organizationMembershipId: context.membershipId },
				select: { organizationMembershipId: true },
			},
		} satisfies Prisma.OrganizationRoleSelect;
	}

	private members(
		tx: Prisma.TransactionClient,
		context: TenantSecurityContext,
		roleId: string,
		after?: string,
	) {
		return tx.organizationMembership.findMany({
			where: {
				organizationId: context.organizationId,
				id: { not: context.membershipId, gt: after },
				status: 'ACTIVE',
				user: {
					status: 'ACTIVE',
					emailVerifiedAt: { not: null },
					platformStaff: null,
					passwordCredential: { is: { disabledAt: null } },
				},
				roles: { none: { organizationRole: { isSystem: true } } },
			},
			orderBy: { id: 'asc' },
			take: PAGE_SIZE + 1,
			select: {
				id: true,
				authorizationVersion: true,
				user: { select: { displayName: true } },
				roles: { where: { organizationRoleId: roleId }, select: { organizationRoleId: true } },
			},
		});
	}
}

function toRole(
	role: {
		id: string;
		key: string;
		name: string;
		description: string | null;
		isSystem: boolean;
		isActive: boolean;
		authorizationVersion: number;
		memberships: readonly unknown[];
		permissions: readonly { organizationPermission: { key: string } }[];
	},
	grants: ReadonlySet<OrganizationPermission>,
	writesEnabled: boolean,
): OrganizationRoleDto {
	const stored = role.permissions.map(({ organizationPermission }) => organizationPermission.key);
	const manageable =
		writesEnabled &&
		role.isActive &&
		!role.isSystem &&
		stored.every(
			(key) =>
				isOrganizationPermission(key) &&
				!OWNER_ONLY_ORGANIZATION_PERMISSIONS.has(key) &&
				grants.has(key),
		);
	return {
		id: role.id,
		name: role.name,
		description: role.description,
		isSystem: role.isSystem,
		isActive: role.isActive,
		version: role.authorizationVersion,
		editable:
			manageable &&
			role.memberships.length === 0 &&
			grants.has(ORGANIZATION_PERMISSION.rolesUpdate),
		assignable: manageable && grants.has(ORGANIZATION_PERMISSION.rolesAssign),
		permissionKeys: isProtectedOrganizationOwner(role)
			? Object.values(ORGANIZATION_PERMISSION)
			: stored.filter(isOrganizationPermission),
	};
}
