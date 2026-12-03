import { Prisma } from '@nexcoderw/akiba-db';

interface SchemaReader {
	$queryRaw(query: Prisma.Sql): PromiseLike<{ ready: boolean }[]>;
}

export class InventorySchemaMissingError extends Error {
	override readonly name = 'InventorySchemaMissingError';
}

/** Inspect the schema used by the API pool without reading tenant records. */
export async function verifyInventorySchema(database: SchemaReader): Promise<void> {
	const [result] = await database.$queryRaw(Prisma.sql`
		SELECT
			to_regclass('public.organization_catalog_items') IS NOT NULL
			AND to_regclass('public.organization_business_audit_events') IS NOT NULL
			AND to_regclass('public.organization_stock_balances') IS NOT NULL
			AND to_regclass('public.organization_stock_movements') IS NOT NULL
			AND to_regclass('public.organization_stock_expiry_balances') IS NOT NULL
			AND to_regclass('public.organization_stock_expiry_allocations') IS NOT NULL AS ready
	`);
	if (result?.ready !== true) {
		throw new InventorySchemaMissingError('The API database is missing catalog or stock tables.');
	}
}
