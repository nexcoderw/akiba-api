import { jest } from '@jest/globals';
import type { Prisma } from '@nexcoderw/akiba-db';

import { subscriptionImpact } from '../../src/modules/platform/subscriptions/subscription-downgrade.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const input = {
	planVersionId: '22222222-2222-4222-8222-222222222222',
	expectedAssignmentId: '33333333-3333-4333-8333-333333333333',
};
const plan = { effectiveAt: new Date('2030-02-01T00:00:00Z'), expiresAt: null, hasRoles: false };
const existing = {
	id: input.expectedAssignmentId,
	expiresAt: null,
	featureKeys: ['organization.roles_management'],
};
const affected = {
	memberCount: 1,
	capabilities: ['organization.members.read'],
	teammates: [{ name: 'Fictional Teammate', capabilityKeys: ['organization.members.read'] }],
	fingerprint: 'original',
};

describe('subscription downgrade preview', () => {
	const query = jest.fn<() => Promise<unknown[]>>();
	const transaction = { $queryRaw: query } as unknown as Prisma.TransactionClient;

	beforeEach(() => query.mockReset());

	it('binds confirmation to the people and capabilities currently affected', async () => {
		query.mockResolvedValueOnce([existing]).mockResolvedValueOnce([affected]);
		const first = await subscriptionImpact(transaction, organizationId, input, plan);
		expect(first.teammates).toEqual(affected.teammates);
		expect(first.memberCount).toBe(1);
		expect(first.confirmationToken).toMatch(/^[a-f0-9]{64}$/u);

		query
			.mockResolvedValueOnce([existing])
			.mockResolvedValueOnce([{ ...affected, fingerprint: 'changed' }]);
		const changed = await subscriptionImpact(transaction, organizationId, input, plan);
		expect(changed.confirmationToken).not.toBe(first.confirmationToken);
	});

	it('does not require confirmation when the resulting plan preserves access', async () => {
		const result = await subscriptionImpact(transaction, organizationId, input, {
			...plan,
			hasRoles: true,
		});
		expect(result.confirmationToken).toBeNull();
		expect(query).not.toHaveBeenCalled();
	});

	it('requires confirmation for a plan that will remove custom grants on expiry', async () => {
		query.mockResolvedValueOnce([]).mockResolvedValueOnce([affected]);
		const result = await subscriptionImpact(transaction, organizationId, input, {
			...plan,
			hasRoles: true,
			expiresAt: new Date('2030-03-01T00:00:00Z'),
		});
		expect(result.endsAtExpiry).toBe(true);
		expect(result.confirmationToken).toMatch(/^[a-f0-9]{64}$/u);
	});
});
