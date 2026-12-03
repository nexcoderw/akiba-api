import { jest } from '@jest/globals';

import { OrganizationStockReportService } from '../../src/modules/owner/inventory/organization-stock-report.service.js';
import { ORGANIZATION_PERMISSION as permission } from '../../src/modules/owner/tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../../src/modules/owner/tenant/tenant-security-context.js';
import { ADVANCED_REPORTS_FEATURE } from '../../src/modules/subscriptions/subscription-entitlements.js';

const context: TenantSecurityContext = {
	principal: 'organization',
	organizationId: '11111111-1111-4111-8111-111111111111',
	organizationSlug: 'fictional',
	membershipId: '33333333-3333-4333-8333-333333333333',
	userId: '44444444-4444-4444-8444-444444444444',
	sessionId: '55555555-5555-4555-8555-555555555555',
	assurance: 'PASSWORD_EMAIL_OTP',
	expiresAt: Date.now() + 60_000,
	requestId: 'stock-report-test',
	resourceScope: { organizationId: '11111111-1111-4111-8111-111111111111', branchIds: [] },
};

const productId = '22222222-2222-4222-8222-222222222222';
const scope = {
	branchId: '66666666-6666-4666-8666-666666666666',
	productName: 'Fictional stock',
	branchName: 'Fictional branch',
	unit: 'kg',
	checkedAt: new Date('2026-12-03T10:00:00Z'),
};
const filters = { branch: 'fictional', from: '2026-12-01', to: '2026-12-02' };

function fixture(canReport = true) {
	const query = jest.fn<(...args: unknown[]) => Promise<unknown[]>>();
	const limit = jest.fn<(...args: unknown[]) => Promise<number>>().mockResolvedValue(0);
	const tx = { $queryRaw: query, $executeRaw: limit };
	const run = jest.fn((_scope: unknown, work: (client: typeof tx) => Promise<unknown>) => work(tx));
	const effective = jest.fn(() =>
		Promise.resolve(
			new Set(canReport ? [permission.stockRead, permission.reportsRead] : [permission.stockRead]),
		),
	);
	type Dependencies = ConstructorParameters<typeof OrganizationStockReportService>;
	const service = new OrganizationStockReportService(
		{ run } as unknown as Dependencies[0],
		{ effectiveInTransaction: effective } as unknown as Dependencies[1],
	);
	return { service, query, limit, run };
}

describe('organization inventory reporting', () => {
	it('uses inclusive Kigali dates and binds the verified tenant and branch in both directions', async () => {
		const { service, query, limit } = fixture();
		query
			.mockResolvedValueOnce([{ featureKeys: [ADVANCED_REPORTS_FEATURE], expiresAt: null }])
			.mockResolvedValueOnce([scope])
			.mockResolvedValueOnce([
				{
					movementCount: '4',
					received: '15.125',
					issued: '1.000',
					transferredIn: '0',
					transferredOut: '2.500',
					wasted: '0.125',
					netChange: '11.500',
				},
			]);
		const result = await service.report(context, productId, filters);
		expect(result.netChange).toBe('11.500');
		expect(result).not.toHaveProperty('branchId');
		const direction = [
			context.organizationId,
			productId,
			scope.branchId,
			new Date('2026-11-30T22:00:00Z'),
			new Date('2026-12-02T22:00:00Z'),
		];
		expect(query.mock.calls[1]?.slice(1)).toEqual([
			context.organizationId,
			productId,
			filters.branch,
		]);
		expect(query.mock.calls[2]?.[1]).toMatchObject({ values: [...direction, ...direction] });
		expect(limit).toHaveBeenCalledTimes(1);
	});

	it('rejects long ranges before opening a transaction', async () => {
		const { service, run } = fixture();
		await expect(
			service.report(context, productId, { ...filters, from: '2026-08-01' }),
		).rejects.toMatchObject({ publicCode: 'VALIDATION_FAILED' });
		expect(run).not.toHaveBeenCalled();
	});

	it('requires the report grant and the Advanced reports entitlement independently', async () => {
		const noPlan = fixture();
		noPlan.query.mockResolvedValueOnce([{ featureKeys: [], expiresAt: null }]);
		await expect(noPlan.service.report(context, productId, filters)).rejects.toMatchObject({
			publicCode: 'ORGANIZATION_FEATURE_NOT_ENTITLED',
		});
		expect(noPlan.query).toHaveBeenCalledTimes(1);

		const noGrant = fixture(false);
		noGrant.query.mockResolvedValueOnce([
			{ featureKeys: [ADVANCED_REPORTS_FEATURE], expiresAt: null },
		]);
		await expect(noGrant.service.report(context, productId, filters)).rejects.toMatchObject({
			publicCode: 'ORGANIZATION_ACCESS_DENIED',
		});
		expect(noGrant.query).toHaveBeenCalledTimes(1);
	});

	it('keeps the overall reconciliation result when the lot differences span pages', async () => {
		const { service, query } = fixture(false);
		const differences = Array.from({ length: 26 }, (_, index) => ({
			expiresOn: `2027-01-${String(index + 1).padStart(2, '0')}`,
			expected: '1.000',
			recorded: '0',
		}));
		query.mockResolvedValueOnce([scope]).mockResolvedValueOnce([
			{
				consistent: false,
				invalidDatedBalance: false,
				expected: '30.000',
				recorded: '30.000',
				expectedDated: '26.000',
				recordedDated: '0',
				lotMismatchCount: '26',
				lotDifferences: differences,
			},
		]);
		const result = await service.reconcile(context, productId, { branch: filters.branch });
		expect(result.consistent).toBe(false);
		expect(result.lotMismatchCount).toBe('26');
		expect(result.lotDifferences).toHaveLength(25);
		expect(result.next).toBe('2027-01-25');
		expect(query).toHaveBeenCalledTimes(2);
	});

	it('returns temporary unavailability when PostgreSQL cancels a reconciliation query', async () => {
		const { service, query } = fixture(false);
		query
			.mockResolvedValueOnce([scope])
			.mockRejectedValueOnce({ severity: 'ERROR', code: '57014' });
		await expect(
			service.reconcile(context, productId, { branch: filters.branch }),
		).rejects.toMatchObject({ publicCode: 'SERVICE_UNAVAILABLE' });
	});
});
