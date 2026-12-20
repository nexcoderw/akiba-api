import { generateInventoryDemo } from '../../scripts/inventory-demo-data.mjs';

describe('synthetic inventory dataset', () => {
	it('generates 2,500 repeatable records with unique SKUs and operation IDs', () => {
		const through = '2026-12-03';
		const dataset = generateInventoryDemo(through);
		expect(dataset).toEqual(generateInventoryDemo(through));
		expect(dataset.summary).toMatchObject({
			products: 250,
			receipts: 1000,
			issues: 1250,
			totalRecords: 2500,
		});
		expect(new Set(dataset.products.map(({ sku }) => sku)).size).toBe(250);
		expect(new Set(dataset.movements.map(({ operationId }) => operationId)).size).toBe(2250);
		const operationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
		expect(dataset.movements.every((movement) => operationId.test(movement.operationId))).toBe(
			true,
		);
		expect(Object.keys(dataset.summary.byMonth)).toHaveLength(12);
		expect(Object.keys(dataset.summary.byBranch)).toHaveLength(3);
	});

	it('covers the requested Kigali days and records receipts before issues', () => {
		const { movements } = generateInventoryDemo('2026-12-03');
		const opening = movements[0]?.occurredAt;
		expect(opening).toBe('2025-12-31T22:00:00.000Z');
		expect(movements.at(-1)?.occurredAt).toBe('2026-12-03T16:00:00.000Z');
		const onHand = new Map<string, number>();
		for (const movement of movements) {
			const key = `${movement.sku}:${movement.branch}`;
			const quantity = Math.round(Number(movement.quantity) * 1000);
			const signed = movement.kind === 'receipt' ? quantity : -quantity;
			const balance = (onHand.get(key) ?? 0) + signed;
			expect(quantity).toBeGreaterThan(0);
			expect(balance).toBeGreaterThanOrEqual(0);
			onHand.set(key, balance);
		}
	});

	it('reconciles final lot and on-hand quantities against the movement totals', () => {
		const { balances, movements } = generateInventoryDemo('2026-12-03');
		const toUnits = (quantity: string) => Math.round(Number(quantity) * 1000);
		const expected = new Map<string, number>();
		for (const { sku, branch, kind, quantity } of movements) {
			const key = `${sku}:${branch}`;
			const units = toUnits(quantity);
			expected.set(key, (expected.get(key) ?? 0) + (kind === 'receipt' ? units : -units));
		}
		expect(balances).toHaveLength(expected.size);
		for (const { sku, branch, onHand, lots } of balances) {
			const total = toUnits(onHand);
			const datedTotal = lots.reduce((sum, lot) => sum + toUnits(lot.quantity), 0);
			expect(total).toBe(expected.get(`${sku}:${branch}`));
			expect(datedTotal).toBeLessThanOrEqual(total);
		}
		const hasExpiredLots = balances.some(({ lots }) =>
			lots.some(({ expiresOn }) => expiresOn < '2026-12-03'),
		);
		expect(hasExpiredLots).toBe(true);
	});

	it.each(['2026-02-30', '2026-01-31', '2027-01-01', '2026-1-01'])(
		'rejects unsupported end date %s',
		(through) => {
			expect(() => generateInventoryDemo(through)).toThrow();
		},
	);
});
