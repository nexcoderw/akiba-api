import { jest } from '@jest/globals';
import type { Prisma } from '@nexcoderw/akiba-db';

import { sanitizedLog } from '../../src/common/logging/sanitized-logger.js';
import {
	InventorySchemaMissingError,
	verifyInventorySchema,
} from '../../src/infrastructure/database/inventory-schema.js';

describe('inventory schema startup check', () => {
	const query = () => jest.fn<(sql: Prisma.Sql) => Promise<{ ready: boolean }[]>>();

	it('checks the catalog and inventory relations in one query', async () => {
		const $queryRaw = query().mockResolvedValue([{ ready: true }]);
		await expect(verifyInventorySchema({ $queryRaw })).resolves.toBeUndefined();
		expect($queryRaw).toHaveBeenCalledTimes(1);
		const sql = $queryRaw.mock.calls[0]?.[0].sql;
		expect(sql).toContain("to_regclass('public.organization_catalog_items')");
		expect(sql).toContain("to_regclass('public.organization_stock_expiry_allocations')");
	});

	it('rejects a database with missing relations', async () => {
		const $queryRaw = query().mockResolvedValue([{ ready: false }]);
		await expect(verifyInventorySchema({ $queryRaw })).rejects.toBeInstanceOf(
			InventorySchemaMissingError,
		);
	});

	it('preserves a query failure for startup handling', async () => {
		const failure = new Error('synthetic database failure');
		const $queryRaw = query().mockRejectedValue(failure);
		await expect(verifyInventorySchema({ $queryRaw })).rejects.toBe(failure);
	});

	it('preserves the diagnostic event with no provider message', () => {
		const event = 'startup.inventory_schema_missing';
		const entry = sanitizedLog({ event, message: 'private provider detail' }, 'error');
		expect(entry.event).toBe(event);
		expect(entry).not.toHaveProperty('message');
	});
});
