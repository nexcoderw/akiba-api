import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { type Prisma, TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import {
	ADVANCED_REPORTS_FEATURE,
	organizationFeatureKeys,
	ROLES_MANAGEMENT_FEATURE,
} from '../../subscriptions/subscription-entitlements.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import {
	ORGANIZATION_PERMISSION as permission,
	type OrganizationPermission,
} from '../tenant/organization-permission.constants.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';

const branches = 'organization.branches';
const audit = 'organization.audit_exports';
const branchFields = { id: true, name: true, code: true, archivedAt: true } as const;
const day = 86_400_000;

@Injectable()
export class OrganizationFeaturesService {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly transactions: TenantTransactionService,
		private readonly authorization: OrganizationAuthorizationService,
	) {}

	private run<T>(
		context: TenantSecurityContext,
		feature: string,
		required: OrganizationPermission,
		work: (
			transaction: Prisma.TransactionClient,
			grants: ReadonlySet<OrganizationPermission>,
			now: Date,
		) => Promise<T>,
		write = false,
	): Promise<T> {
		this.tenants.assert(context);
		const { organizationId } = context;
		return this.transactions.run({ organizationId }, async (tx) => {
			if (write) {
				const [organization] = await tx.$queryRaw<{ id: string }[]>`
					SELECT id FROM public.organizations
					WHERE id = ${organizationId}::uuid AND status = 'active' FOR UPDATE
				`;
				if (!organization) throw new ApiProblemException('ORGANIZATION_UNAVAILABLE');
			}
			const now = new Date();
			const keys = await organizationFeatureKeys(tx, organizationId, now);
			const grants = await this.authorization.effectiveInTransaction(
				tx,
				context,
				keys.includes(ROLES_MANAGEMENT_FEATURE),
			);
			if (!grants.has(required)) throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
			if (!keys.includes(feature)) {
				throw new ApiProblemException('ORGANIZATION_FEATURE_NOT_ENTITLED');
			}
			return work(tx, grants, now);
		});
	}

	readBranches(context: TenantSecurityContext, after?: string) {
		const { organizationId } = context;
		return this.run(context, branches, permission.branchesRead, async (tx, grants) => {
			const rows = await tx.organizationBranch.findMany({
				where: { organizationId, ...(after ? { code: { gt: after } } : {}) },
				orderBy: { code: 'asc' },
				take: 26,
				select: branchFields,
			});
			const page = rows.slice(0, 25);
			return {
				branches: page,
				next: rows.length > page.length ? (page.at(-1)?.code ?? null) : null,
				canCreate: grants.has(permission.branchesCreate),
				canArchive: grants.has(permission.branchesArchive),
			};
		});
	}

	createBranch(context: TenantSecurityContext, name: string, code: string) {
		return this.run(
			context,
			branches,
			permission.branchesCreate,
			async (tx) => {
				const id = randomUUID();
				const created = await tx.organizationBranch.createMany({
					data: { id, organizationId: context.organizationId, name, code },
					skipDuplicates: true,
				});
				if (created.count !== 1) throw new ApiProblemException('ORGANIZATION_BRANCH_CODE_CONFLICT');
				await this.record(tx, context, id, 'branch_created');
			},
			true,
		);
	}

	archiveBranch(context: TenantSecurityContext, id: string) {
		return this.run(
			context,
			branches,
			permission.branchesArchive,
			async (tx, _grants, now) => {
				const balance = await tx.organizationStockBalance.findFirst({
					where: { organizationId: context.organizationId, branchId: id, quantity: { gt: 0 } },
					select: { productId: true },
				});
				if (balance) throw new ApiProblemException('STOCK_RESOURCE_CONFLICT');
				const archived = await tx.organizationBranch.updateMany({
					where: { organizationId: context.organizationId, id, archivedAt: null },
					data: { archivedAt: now },
				});
				if (archived.count !== 1) throw new ApiProblemException('RESOURCE_NOT_FOUND');
				await this.record(tx, context, id, 'branch_archived');
			},
			true,
		);
	}

	private async record(
		tx: Prisma.TransactionClient,
		context: TenantSecurityContext,
		targetBranchId: string,
		action: 'branch_created' | 'branch_archived',
	): Promise<void> {
		await tx.organizationAuthorizationAuditEvent.create({
			data: {
				organizationId: context.organizationId,
				actorMembershipId: context.membershipId,
				actorUserId: context.userId,
				requestId: context.requestId,
				targetBranchId,
				action,
			},
		});
	}

	readReport(context: TenantSecurityContext) {
		const { organizationId } = context;
		return this.run(
			context,
			ADVANCED_REPORTS_FEATURE,
			permission.reportsRead,
			async (tx, _grants, now) => {
				const windowStart = new Date(now.getTime() - 30 * day);
				const memberships = await tx.organizationMembership.groupBy({
					by: ['status'],
					where: { organizationId },
					_count: { _all: true },
				});
				const activeCustomRoles = await tx.organizationRole.count({
					where: { organizationId, isSystem: false, isActive: true },
				});
				const accessEvents = await tx.organizationAuthorizationAuditEvent.count({
					where: { organizationId, occurredAt: { gte: windowStart, lte: now } },
				});
				return {
					windowStart,
					asOf: now,
					memberships: memberships.map(({ status, _count }) => ({ status, count: _count._all })),
					activeCustomRoles,
					accessEvents,
				};
			},
		);
	}

	readAudit(context: TenantSecurityContext, after?: string) {
		const { organizationId } = context;
		return this.run(context, audit, permission.auditExport, async (tx, _grants, now) => {
			const range = { gte: new Date(now.getTime() - 90 * day), lte: now };
			const where = { organizationId, occurredAt: range };
			const cursor = after
				? await tx.organizationAuthorizationAuditEvent.findFirst({
						where: { ...where, id: after },
						select: { id: true },
					})
				: null;
			if (after && !cursor) throw new ApiProblemException('RESOURCE_NOT_FOUND');

			const rows = await tx.organizationAuthorizationAuditEvent.findMany({
				where,
				...(cursor ? { cursor, skip: 1 } : {}),
				select: {
					id: true,
					occurredAt: true,
					action: true,
					actorMembershipId: true,
					targetMembershipId: true,
					targetRoleId: true,
					targetBranchId: true,
				},
				orderBy: [{ occurredAt: 'desc' }, { id: 'asc' }],
				take: 101,
			});
			const page = rows.slice(0, 100);
			return {
				events: page,
				next: rows.length > page.length ? (page.at(-1)?.id ?? null) : null,
			};
		});
	}
}
