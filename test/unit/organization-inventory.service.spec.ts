import { jest } from '@jest/globals';
import { Prisma } from '@nexcoderw/akiba-db';

import { OrganizationInventoryService } from '../../src/modules/owner/inventory/organization-inventory.service.js';
import { ORGANIZATION_PERMISSION as permission } from '../../src/modules/owner/tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../../src/modules/owner/tenant/tenant-security-context.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const productId = '22222222-2222-4222-8222-222222222222';
const sourceId = '66666666-6666-4666-8666-666666666666';
const destinationId = '77777777-7777-4777-8777-777777777777';
const context: TenantSecurityContext = {
	principal: 'organization',
	organizationId,
	organizationSlug: 'fictional',
	membershipId: '33333333-3333-4333-8333-333333333333',
	userId: '44444444-4444-4444-8444-444444444444',
	sessionId: '55555555-5555-4555-8555-555555555555',
	assurance: 'PASSWORD_EMAIL_OTP',
	expiresAt: Date.now() + 60_000,
	requestId: 'stock-test',
	resourceScope: { organizationId, branchIds: [] },
};
const transfer = {
	operationId: '88888888-8888-4888-8888-888888888888',
	kind: 'transfer',
	source: 'source',
	destination: 'destination',
	quantity: '2.125',
	reason: 'Fictional replenishment',
} as const;

function fixture(canPost = true) {
	const insert = jest
		.fn<(args: { data: { requestHash: string } }) => Promise<{ count: number }>>()
		.mockResolvedValue({ count: 1 });
	const previous = jest.fn<() => Promise<{ requestHash: string } | null>>().mockResolvedValue(null);
	const balance = jest
		.fn<() => Promise<{ quantity: Prisma.Decimal } | null>>()
		.mockResolvedValue(null);
	const save = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue({});
	const audit = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
	const branches = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue([
		{ id: sourceId, code: 'source' },
		{ id: destinationId, code: 'destination' },
	]);
	const tx = {
		$queryRaw: jest
			.fn<() => Promise<unknown>>()
			.mockResolvedValue([
				{
					id: organizationId,
					name: 'Fictional item',
					unit: 'kg',
					kind: 'product',
					archivedAt: null,
				},
			]),
		organizationStockMovement: { findUnique: previous, createMany: insert },
		organizationStockBalance: { findUnique: balance, upsert: save },
		organizationBranch: { findMany: branches },
	};
	const run = jest.fn((_scope: unknown, work: (client: typeof tx) => Promise<unknown>) => work(tx));
	const authorization = {
		effectiveInTransaction: jest.fn(() =>
			Promise.resolve(new Set(canPost ? [permission.stockManage] : [permission.stockRead])),
		),
	};
	type Dependencies = ConstructorParameters<typeof OrganizationInventoryService>;
	const service = new OrganizationInventoryService(
		{ run } as unknown as Dependencies[0],
		authorization as unknown as Dependencies[1],
		{ record: audit } as unknown as Dependencies[2],
	);
	return { service, balance, save, audit, previous, insert, branches, run };
}

describe('organization stock posting', () => {
	it('changes both branch balances at decimal precision and records the actor', async () => {
		const { service, balance, save, audit, branches, run } = fixture();
		balance.mockResolvedValueOnce({ quantity: new Prisma.Decimal('3.000') });
		await service.post(context, productId, transfer);
		expect(run.mock.calls[0]?.[0]).toEqual({ organizationId });
		expect(branches.mock.calls[0]?.[0]).toMatchObject({
			where: { organizationId, archivedAt: null },
		});
		expect(save.mock.calls[0]?.[0]).toMatchObject({
			update: { quantity: new Prisma.Decimal('0.875') },
		});
		expect(save.mock.calls[1]?.[0]).toMatchObject({
			update: { quantity: new Prisma.Decimal('2.125') },
		});
		expect(audit.mock.calls[0]?.[1]).toBe(context);
		expect(audit.mock.calls[0]?.[2]).toMatchObject({
			action: 'stock_transferred',
			resourceId: transfer.operationId,
			changes: {
				sourceBalance: { before: '3.000', after: '0.875' },
				destinationBalance: { before: '0.000', after: '2.125' },
			},
		});
	});

	it('rejects insufficient stock before changing balances or writing the audit event', async () => {
		const { service, save, audit } = fixture();
		await expect(service.post(context, productId, transfer)).rejects.toMatchObject({
			publicCode: 'STOCK_INSUFFICIENT',
		});
		expect(save).not.toHaveBeenCalled();
		expect(audit).not.toHaveBeenCalled();
	});

	it('replays the original operation once and rejects a reused key with different inputs', async () => {
		const { service, balance, previous, insert, save, audit } = fixture();
		balance.mockResolvedValueOnce({ quantity: new Prisma.Decimal('3.000') });
		await service.post(context, productId, transfer);
		const recorded = insert.mock.calls[0]?.[0].data;
		if (!recorded) throw new Error('Expected an inserted movement.');
		previous.mockResolvedValue(recorded);
		await service.post(context, productId, { ...transfer, quantity: '2.125' });
		await expect(
			service.post(context, productId, { ...transfer, quantity: '1' }),
		).rejects.toMatchObject({ publicCode: 'STOCK_MOVEMENT_CONFLICT' });
		expect(insert).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(2);
		expect(audit).toHaveBeenCalledTimes(1);
	});

	it('denies a read-only member before reserving a stock movement', async () => {
		const { service, insert } = fixture(false);
		await expect(service.post(context, productId, transfer)).rejects.toMatchObject({
			publicCode: 'ORGANIZATION_ACCESS_DENIED',
		});
		expect(insert).not.toHaveBeenCalled();
	});
});
