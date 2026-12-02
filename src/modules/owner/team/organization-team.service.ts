import { Injectable } from '@nestjs/common';
import { OrganizationMembershipStatus, TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import type { TeamMembersDto } from './organization-team.dto.js';

const PAGE_SIZE = 25;

@Injectable()
export class OrganizationTeamService {
	constructor(
		private readonly access: TenantAuthorizationService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly transactions: TenantTransactionService,
	) {}

	list(context: TenantSecurityContext, after?: string): Promise<TeamMembersDto> {
		this.access.assert(context);
		return this.transactions.run(
			{ organizationId: context.organizationId },
			async (tx) => {
				const permissions = await this.authorization.effectiveInTransaction(tx, context);
				if (!permissions.has(ORGANIZATION_PERMISSION.membersRead))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				const rows = await tx.organizationMembership.findMany({
					where: {
						organizationId: context.organizationId,
						status: { not: OrganizationMembershipStatus.PENDING },
						id: after === undefined ? undefined : { gt: after },
					},
					orderBy: { id: 'asc' },
					take: PAGE_SIZE + 1,
					select: {
						id: true,
						status: true,
						authorizationVersion: true,
						displayName: true,
						phoneNumber: true,
						photoPublicId: true,
						user: { select: { email: true, displayName: true } },
						roles: {
							where: { organizationRole: { key: 'owner', isSystem: true, isActive: true } },
							take: 1,
							select: { organizationRoleId: true },
						},
					},
				});
				const items = rows.slice(0, PAGE_SIZE).map((row) => ({
					id: row.id,
					status: row.status,
					version: row.authorizationVersion,
					email: row.user.email,
					displayName: row.displayName ?? row.user.displayName,
					isOwner: row.roles.length > 0,
					phoneNumber: row.phoneNumber,
					hasPhoto: row.photoPublicId !== null,
				}));
				return { items, next: rows.length > PAGE_SIZE ? (items.at(-1)?.id ?? null) : null };
			},
			{ maxWait: 5_000, timeout: 10_000 },
		);
	}
}
