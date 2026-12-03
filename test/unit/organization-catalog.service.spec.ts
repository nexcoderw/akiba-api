import { jest } from '@jest/globals';
import { Prisma, type TenantTransactionService } from '@nexcoderw/akiba-db';

import { OrganizationBusinessAuditService } from '../../src/modules/owner/catalog/organization-business-audit.service.js';
import { OrganizationCatalogService } from '../../src/modules/owner/catalog/organization-catalog.service.js';
import type { OrganizationAuthorizationService } from '../../src/modules/owner/tenant/organization-authorization.service.js';
import {
	ORGANIZATION_PERMISSION as permission,
	type OrganizationPermission,
} from '../../src/modules/owner/tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../../src/modules/owner/tenant/tenant-security-context.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const itemId = '22222222-2222-4222-8222-222222222222';
const context: TenantSecurityContext = {
	principal: 'organization',
	organizationId,
	organizationSlug: 'fictional',
	membershipId: '33333333-3333-4333-8333-333333333333',
	userId: '44444444-4444-4444-8444-444444444444',
	sessionId: '55555555-5555-4555-8555-555555555555',
	assurance: 'AAL2',
	expiresAt: Date.now() + 60_000,
	requestId: 'catalog-test',
	resourceScope: { organizationId, branchIds: [] },
};
const input = {
	name: ' Fictional item ',
	kind: 'product',
	sku: 'sample-01',
	unit: 'each',
	price: '2500',
	currency: 'RWF',
} as const;

function fixture(permissions: OrganizationPermission[]) {
	const item = {
		id: itemId,
		name: 'Fictional item',
		kind: 'product',
		sku: 'SAMPLE-01',
		unit: 'each',
		price: new Prisma.Decimal('2500'),
		currency: 'RWF',
		archivedAt: null,
		version: 1,
	};
	const create = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue(item);
	const update = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue({ count: 0 });
	const record = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue({});
	const tx = {
		$queryRaw: jest.fn<() => Promise<unknown>>().mockResolvedValue([{ id: organizationId }]),
		organizationCatalogItem: {
			create,
			findFirst: jest.fn<() => Promise<unknown>>().mockResolvedValue(item),
			updateMany: update,
		},
		organizationMembership: {
			findFirst: jest.fn<() => Promise<unknown>>().mockResolvedValue({
				displayName: null,
				user: { displayName: 'Catalog manager' },
			}),
		},
		organizationBusinessAuditEvent: { create: record },
	};
	const run = jest.fn((_scope: unknown, work: (client: typeof tx) => Promise<unknown>) => work(tx));
	const authorization = {
		effectiveInTransaction: jest
			.fn<() => Promise<ReadonlySet<OrganizationPermission>>>()
			.mockResolvedValue(new Set(permissions)),
	};
	const service = new OrganizationCatalogService(
		{ run } as unknown as TenantTransactionService,
		authorization as unknown as OrganizationAuthorizationService,
		new OrganizationBusinessAuditService(),
	);
	return { service, run, create, record, update };
}

describe('OrganizationCatalogService', () => {
	it('captures the actor and catalog changes in the same tenant transaction', async () => {
		const { service, run, create, record } = fixture([permission.catalogManage]);
		await service.create(context, input);
		expect(run).toHaveBeenCalledTimes(1);
		expect(run.mock.calls[0]?.[0]).toEqual({ organizationId });
		expect(create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: {
					...input,
					organizationId,
					name: 'Fictional item',
					sku: 'SAMPLE-01',
					price: new Prisma.Decimal('2500'),
				},
			}),
		);
		expect(record.mock.calls[0]?.[0]).toMatchObject({
			data: {
				organizationId,
				actorMembershipId: context.membershipId,
				actorUserId: context.userId,
				actorName: 'Catalog manager',
				resourceId: itemId,
				action: 'catalog_item_created',
				changes: { price: { before: null, after: '2500.00' } },
			},
		});
	});

	it('cannot write a catalog item without the manage permission', async () => {
		const { service, create, record } = fixture([permission.catalogRead]);
		await expect(service.create(context, input)).rejects.toMatchObject({ status: 403 });
		expect(create).not.toHaveBeenCalled();
		expect(record).not.toHaveBeenCalled();
	});

	it('does not log a change when a concurrent edit wins', async () => {
		const { service, update, record } = fixture([permission.catalogManage]);
		await expect(
			service.update(context, itemId, { ...input, name: 'Changed', expectedVersion: 1 }),
		).rejects.toMatchObject({ status: 412 });
		expect(update).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { id: itemId, organizationId, version: 1, archivedAt: null },
			}),
		);
		expect(record).not.toHaveBeenCalled();
	});
});
