import { Injectable } from '@nestjs/common';
import type { Prisma } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';

export type BusinessChanges = Record<string, { before: string | null; after: string | null }>;

@Injectable()
export class OrganizationBusinessAuditService {
	async record(
		tx: Prisma.TransactionClient,
		context: TenantSecurityContext,
		event: {
			action: string;
			resourceId: string;
			resourceName: string;
			changes: BusinessChanges;
			occurredAt?: Date;
		},
	): Promise<void> {
		const { organizationId, membershipId, userId, requestId } = context;
		const actor = await tx.organizationMembership.findFirst({
			where: { id: membershipId, organizationId, userId, status: 'ACTIVE' },
			select: { displayName: true, user: { select: { displayName: true } } },
		});
		if (!actor) throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
		await tx.organizationBusinessAuditEvent.create({
			data: {
				...event,
				organizationId,
				actorMembershipId: membershipId,
				actorUserId: userId,
				actorName: actor.displayName ?? actor.user.displayName,
				requestId,
			},
		});
	}
}
