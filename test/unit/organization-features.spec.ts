import { jest } from '@jest/globals';

import { OrganizationFeaturesService } from '../../src/modules/owner/features/organization-features.service.js';
import {
	ORGANIZATION_PERMISSION as permission,
	type OrganizationPermission,
} from '../../src/modules/owner/tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../../src/modules/owner/tenant/tenant-security-context.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const branchId = '22222222-2222-4222-8222-222222222222';
const context: TenantSecurityContext = {
	principal: 'organization',
	organizationId,
	organizationSlug: 'kimihurura',
	membershipId: '33333333-3333-4333-8333-333333333333',
	userId: '44444444-4444-4444-8444-444444444444',
	sessionId: '55555555-5555-4555-8555-555555555555',
	assurance: 'AAL2',
	expiresAt: Date.now() + 60_000,
	requestId: 'req_66666666-6666-4666-8666-666666666666',
	resourceScope: { organizationId, branchIds: [] },
};

function fixture(keys: string[], grants: OrganizationPermission[]) {
	const query = jest
		.fn<() => Promise<unknown>>()
		.mockResolvedValue([{ featureKeys: keys, expiresAt: null }]);
	const branches = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue([]);
	const archive = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue({ count: 0 });
	const events = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue([]);
	const findCursor = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue(null);
	const audit = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue({});
	const memberships = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue([]);
	const rolesCount = jest.fn<(args: unknown) => Promise<number>>().mockResolvedValue(5);
	const eventsCount = jest.fn<(args: unknown) => Promise<number>>().mockResolvedValue(7);
	const stock = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue(null);
	const transaction = {
		$queryRaw: query,
		organizationBranch: { findMany: branches, updateMany: archive },
		organizationStockBalance: { findFirst: stock },
		organizationMembership: { groupBy: memberships },
		organizationRole: { count: rolesCount },
		organizationAuthorizationAuditEvent: {
			create: audit,
			findMany: events,
			findFirst: findCursor,
			count: eventsCount,
		},
	};
	const run = jest.fn((_scope: unknown, work: (tx: typeof transaction) => unknown) =>
		work(transaction),
	);
	type Dependencies = ConstructorParameters<typeof OrganizationFeaturesService>;
	const assert = jest.fn();
	const effective =
		jest.fn<
			(
				tx: unknown,
				tenant: TenantSecurityContext,
				rolesEntitled: boolean,
			) => Promise<ReadonlySet<OrganizationPermission>>
		>();
	effective.mockResolvedValue(new Set(grants));
	const service = new OrganizationFeaturesService(
		{ assert } as unknown as Dependencies[0],
		{ run } as unknown as Dependencies[1],
		{ effectiveInTransaction: effective } as unknown as Dependencies[2],
	);
	return {
		service,
		branches,
		archive,
		stock,
		audit,
		events,
		findCursor,
		memberships,
		rolesCount,
		eventsCount,
		run,
		effective,
	};
}

describe('organization plan features', () => {
	it('blocks branch reads after plan access is removed even when permission remains', async () => {
		const { service, branches } = fixture([], [permission.branchesRead]);
		await expect(service.readBranches(context)).rejects.toMatchObject({
			publicCode: 'ORGANIZATION_FEATURE_NOT_ENTITLED',
		});
		expect(branches).not.toHaveBeenCalled();
	});

	it('denies an entitled caller without the required live permission', async () => {
		const { service, branches } = fixture(['organization.branches'], []);
		await expect(service.readBranches(context)).rejects.toMatchObject({
			publicCode: 'ORGANIZATION_ACCESS_DENIED',
		});
		expect(branches).not.toHaveBeenCalled();
	});

	it('scopes branch pagination to the verified tenant and checks role entitlement', async () => {
		const { service, run, branches, effective } = fixture(
			['organization.branches', 'organization.roles_management'],
			[permission.branchesRead],
		);
		await expect(service.readBranches(context, 'kigali')).resolves.toEqual({
			branches: [],
			next: null,
			canArchive: false,
			canCreate: false,
		});
		expect(run.mock.calls[0]?.[0]).toEqual({ organizationId });
		expect(effective.mock.calls[0]?.slice(1)).toEqual([context, true]);
		expect(branches).toHaveBeenCalledWith({
			where: { organizationId, code: { gt: 'kigali' } },
			orderBy: { code: 'asc' },
			take: 26,
			select: { id: true, name: true, code: true, archivedAt: true },
		});
	});

	it('makes cross-tenant branch IDs indistinguishable from missing ones', async () => {
		const { service, archive, audit } = fixture(
			['organization.branches'],
			[permission.branchesArchive],
		);
		await expect(service.archiveBranch(context, branchId)).rejects.toMatchObject({
			publicCode: 'RESOURCE_NOT_FOUND',
		});
		expect(archive.mock.calls[0]?.[0]).toMatchObject({
			where: { organizationId, id: branchId, archivedAt: null },
		});
		expect(audit).not.toHaveBeenCalled();
	});

	it('records an archive with the verified actor and scoped target', async () => {
		const { service, archive, audit } = fixture(
			['organization.branches'],
			[permission.branchesArchive],
		);
		archive.mockResolvedValueOnce({ count: 1 });
		await service.archiveBranch(context, branchId);
		expect(audit).toHaveBeenCalledWith({
			data: {
				organizationId,
				actorMembershipId: context.membershipId,
				actorUserId: context.userId,
				requestId: context.requestId,
				targetBranchId: branchId,
				action: 'branch_archived',
			},
		});
	});

	it('keeps a branch with stock available for outgoing movements', async () => {
		const { service, stock, archive, audit } = fixture(
			['organization.branches'],
			[permission.branchesArchive],
		);
		stock.mockResolvedValueOnce({ productId: branchId });
		await expect(service.archiveBranch(context, branchId)).rejects.toMatchObject({
			publicCode: 'STOCK_RESOURCE_CONFLICT',
		});
		expect(archive).not.toHaveBeenCalled();
		expect(audit).not.toHaveBeenCalled();
	});

	it('uses tenant predicates for every aggregate and bounds the event period', async () => {
		const { service, memberships, rolesCount, eventsCount } = fixture(
			['organization.advanced_reports'],
			[permission.reportsRead],
		);
		const report = await service.readReport(context);
		expect(report.asOf.getTime() - report.windowStart.getTime()).toBe(30 * 86_400_000);
		expect(report.activeCustomRoles).toBe(5);
		expect(report.accessEvents).toBe(7);
		expect(memberships.mock.calls[0]?.[0]).toMatchObject({ where: { organizationId } });
		expect(rolesCount.mock.calls[0]?.[0]).toMatchObject({
			where: { organizationId, isActive: true, isSystem: false },
		});
		expect(eventsCount).toHaveBeenCalledWith({
			where: { organizationId, occurredAt: { gte: report.windowStart, lte: report.asOf } },
		});
	});
	it('rejects an audit cursor outside the tenant and does not query its events', async () => {
		const { service, findCursor, events } = fixture(
			['organization.audit_exports'],
			[permission.auditExport],
		);
		await expect(service.readAudit(context, branchId)).rejects.toMatchObject({
			publicCode: 'RESOURCE_NOT_FOUND',
		});
		expect(findCursor.mock.calls[0]?.[0]).toMatchObject({
			where: { organizationId, id: branchId },
		});
		expect(events).not.toHaveBeenCalled();
	});
});
