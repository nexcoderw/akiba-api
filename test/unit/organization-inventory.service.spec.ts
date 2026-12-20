import { jest } from '@jest/globals';
import { Prisma } from '@nexcoderw/akiba-db';

import { INVENTORY_DEMO_SLUG } from '../../src/modules/owner/inventory/inventory-demo-history.js';
import { inventoryDemoProductId } from '../../src/modules/owner/inventory/inventory-demo-import.service.js';
import { OrganizationInventoryService } from '../../src/modules/owner/inventory/organization-inventory.service.js';
import { OrganizationStockExpiryService } from '../../src/modules/owner/inventory/organization-stock-expiry.service.js';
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
	const balance = jest.fn<() => Promise<{ quantity: Prisma.Decimal } | null>>();
	balance.mockResolvedValue(null);
	const save = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue({});
	const audit = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
	const apply = jest.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
	const branches = jest.fn<(args: unknown) => Promise<unknown>>().mockResolvedValue([
		{ id: sourceId, code: 'source' },
		{ id: destinationId, code: 'destination' },
	]);
	const query = jest.fn<() => Promise<unknown>>();
	query.mockResolvedValue([
		{ id: organizationId, name: 'Fictional item', unit: 'kg', kind: 'product', archivedAt: null },
	]);
	const tx = {
		$queryRaw: query,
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
		{ record: audit },
		{ apply },
	);
	return { service, balance, save, audit, apply, previous, insert, branches, run };
}

describe('organization stock posting', () => {
	it('uses a stable, tenant-bound UUID supported by inventory product routes', () => {
		const id = inventoryDemoProductId(organizationId, 'fictional-batch', 'DEMO-0001');
		expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
		expect(inventoryDemoProductId(organizationId, 'fictional-batch', 'DEMO-0001')).toBe(id);
		expect(inventoryDemoProductId(sourceId, 'fictional-batch', 'DEMO-0001')).not.toBe(id);
	});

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

	it('records an audited waste movement for the selected expiry lot', async () => {
		const { service, balance, apply, audit, branches } = fixture();
		balance.mockResolvedValueOnce({ quantity: new Prisma.Decimal('3.000') });
		branches.mockResolvedValueOnce([{ id: sourceId, code: transfer.source }]);
		const expiresOn = '2026-11-30';
		await service.post(context, productId, {
			operationId: transfer.operationId,
			kind: 'waste',
			source: transfer.source,
			quantity: '1.000',
			reason: 'Expired stock',
			expiresOn,
		});
		expect(apply.mock.calls[0]?.[1]).toMatchObject({
			kind: 'waste',
			expiresOn,
			sourceBefore: '3.000',
			destination: null,
		});
		expect(audit.mock.calls[0]?.[2]).toMatchObject({
			action: 'stock_wasted',
			changes: { expiry: { after: expiresOn } },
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

	it('dates demo ledger, expiry allocation and audit writes consistently', async () => {
		const previousMode = process.env.NODE_ENV;
		process.env.NODE_ENV = 'development';
		try {
			const { service, insert, apply, audit, previous } = fixture();
			const demo = { ...context, organizationSlug: INVENTORY_DEMO_SLUG };
			const occurredAt = new Date('2026-01-03T09:00:00Z');
			const history = { occurredAt, batch: 'fictional-inventory-batch' };
			const input = {
				operationId: transfer.operationId,
				kind: 'receipt',
				destination: transfer.destination,
				quantity: '2.125',
				reason: 'Fictional opening stock',
				expiresOn: '2026-01-04',
			} as const;
			await service.importDemoMovement(demo, productId, input, history);
			expect(insert.mock.calls[0]?.[0].data).toMatchObject({ occurredAt });
			expect(apply.mock.calls[0]?.[1]).toMatchObject({ occurredAt, expiresOn: input.expiresOn });
			expect(audit.mock.calls[0]?.[1]).toBe(demo);
			expect(audit.mock.calls[0]?.[2]).toMatchObject({
				occurredAt,
				changes: { importBatch: { after: history.batch } },
			});
			const recorded = insert.mock.calls[0]?.[0].data;
			if (!recorded) throw new Error('Expected the demo movement to be recorded.');
			previous.mockResolvedValue(recorded);
			await service.importDemoMovement(demo, productId, input, history);
			await expect(
				service.importDemoMovement(demo, productId, input, {
					...history,
					occurredAt: new Date('2026-01-04T09:00:00Z'),
				}),
			).rejects.toMatchObject({ publicCode: 'STOCK_MOVEMENT_CONFLICT' });
			expect(insert).toHaveBeenCalledTimes(1);
			expect(audit).toHaveBeenCalledTimes(1);
		} finally {
			if (previousMode === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = previousMode;
		}
	});

	it('refuses historical writes outside the designated development tenant', () => {
		const previousMode = process.env.NODE_ENV;
		try {
			const { service, run } = fixture();
			const history = { occurredAt: new Date('2026-01-03T09:00:00Z'), batch: 'fictional' };
			process.env.NODE_ENV = 'development';
			expect(() => service.importDemoMovement(context, productId, transfer, history)).toThrow();
			process.env.NODE_ENV = 'production';
			const demo = { ...context, organizationSlug: INVENTORY_DEMO_SLUG };
			expect(() => service.importDemoMovement(demo, productId, transfer, history)).toThrow();
			expect(run).not.toHaveBeenCalled();
		} finally {
			if (previousMode === undefined) delete process.env.NODE_ENV;
			else process.env.NODE_ENV = previousMode;
		}
	});
});

describe('dated stock allocation', () => {
	it('checks the Kigali business day of a historical receipt in the allocation query', async () => {
		const expiry = new OrganizationStockExpiryService();
		const write = jest.fn<(...args: unknown[]) => Promise<number>>().mockResolvedValue(1);
		const occurredAt = new Date('2026-01-02T22:30:00Z');
		await expiry.apply({ $executeRaw: write } as unknown as Prisma.TransactionClient, {
			organizationId,
			productId,
			movementId: transfer.operationId,
			source: null,
			destination: destinationId,
			sourceBefore: null,
			expiresOn: '2026-01-04',
			kind: 'receipt',
			quantity: new Prisma.Decimal('2.000'),
			occurredAt,
		});
		const date = write.mock.calls[0]?.at(-1);
		expect(date).toMatchObject({ values: [occurredAt] });
	});

	it('rejects issuing from expired stock even when the on-hand balance is sufficient', async () => {
		const expiry = new OrganizationStockExpiryService();
		const write = jest.fn<() => Promise<number>>().mockResolvedValue(0);
		const tx = {
			$queryRaw: jest
				.fn<() => Promise<unknown>>()
				.mockResolvedValue([{ dated: '5.000', expired: '4.000', selected: '0' }]),
			$executeRaw: write,
		};
		await expect(
			expiry.apply(tx as unknown as Prisma.TransactionClient, {
				organizationId,
				productId,
				movementId: transfer.operationId,
				source: sourceId,
				destination: null,
				sourceBefore: '5.000',
				expiresOn: null,
				kind: 'issue',
				quantity: new Prisma.Decimal('2.000'),
			}),
		).rejects.toMatchObject({ publicCode: 'STOCK_EXPIRY_CONFLICT' });
		expect(write).not.toHaveBeenCalled();
	});

	it('keeps undated waste separate from stock tracked by expiry date', async () => {
		const expiry = new OrganizationStockExpiryService();
		const write = jest.fn<() => Promise<number>>().mockResolvedValue(0);
		const tx = {
			$queryRaw: jest
				.fn<() => Promise<unknown>>()
				.mockResolvedValue([{ dated: '3.000', expired: '1.000', selected: '0' }]),
			$executeRaw: write,
		};
		await expiry.apply(tx as unknown as Prisma.TransactionClient, {
			organizationId,
			productId,
			movementId: transfer.operationId,
			source: sourceId,
			destination: null,
			sourceBefore: '5.000',
			expiresOn: null,
			kind: 'waste',
			quantity: new Prisma.Decimal('2.000'),
		});
		expect(write).not.toHaveBeenCalled();
	});
});
