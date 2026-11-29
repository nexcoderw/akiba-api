import {
	activeSubscription,
	organizationFeatureKeys,
	type SubscriptionAssignment,
} from '../../src/modules/subscriptions/subscription-entitlements.js';

const organizationId = '47cc9f4f-30d4-4410-9050-3379185b8fa7';
const feature = 'organization.roles_management';
const now = new Date('2030-01-05T00:00:00.000Z');
const assignment: SubscriptionAssignment = {
	id: '1c865471-9df7-4d10-93b1-bb79ffa8419d',
	planVersionId: '69d801d7-0f90-4e2c-96fb-9f497f014253',
	name: 'Team',
	version: 1,
	effectiveAt: new Date('2030-01-01T00:00:00.000Z'),
	expiresAt: null,
	featureKeys: [feature],
};

function database(rows: SubscriptionAssignment[]) {
	return {
		$queryRaw<T>(): Promise<T> {
			return Promise.resolve(rows as unknown as T);
		},
	};
}

describe('subscription entitlements', () => {
	it('returns the features of the effective assignment', async () => {
		await expect(
			organizationFeatureKeys(database([assignment]), organizationId, now),
		).resolves.toEqual([feature]);
	});

	it('denies features if no eligible assignment is selected or the plan has no features', async () => {
		for (const rows of [[], [{ ...assignment, featureKeys: [] }]]) {
			await expect(organizationFeatureKeys(database(rows), organizationId, now)).resolves.toEqual(
				[],
			);
		}
	});

	it.each([new Date('2030-01-04T00:00:00.000Z'), now])(
		'ends access at the expiry boundary and never falls back to a prior assignment (%s)',
		async (expiresAt) => {
			const previous = { ...assignment, id: '4afcd689-206c-4c77-8072-e10955d5de4e' };
			const result = await activeSubscription(
				database([{ ...assignment, expiresAt }, previous]),
				organizationId,
				now,
			);
			expect(result).toBeNull();
		},
	);
});
