import { jest } from '@jest/globals';
import { OrganizationStatus } from '@nexcoderw/akiba-db';

import type { OwnerPrincipal } from '../../src/modules/owner/auth/owner-auth.types.js';
import { TenantAuthorizationService } from '../../src/modules/owner/tenant/tenant-authorization.service.js';

const access = {
	organizationId: '11111111-1111-4111-8111-111111111111',
	membershipId: '22222222-2222-4222-8222-222222222222',
	name: 'Fictional demo workspace',
	slug: 'akiba-inventory-demo',
	status: OrganizationStatus.ACTIVE,
	roles: ['owner'],
};

function fixture(overrides: Partial<OwnerPrincipal> = {}) {
	const principal: OwnerPrincipal = {
		sessionId: '33333333-3333-4333-8333-333333333333',
		userId: '44444444-4444-4444-8444-444444444444',
		displayName: 'Fictional owner',
		email: 'demo@example.com',
		assurance: 'PASSWORD_EMAIL_OTP',
		expiresAt: new Date(Date.now() + 60_000),
		organizations: [access],
		...overrides,
	};
	const openSession = jest.fn(() => 'synthetic-session');
	const authenticate = jest.fn(() => Promise.resolve(principal));
	type Dependencies = ConstructorParameters<typeof TenantAuthorizationService>;
	const service = new TenantAuthorizationService(
		{} as Dependencies[0],
		{ openSession } as unknown as Dependencies[1],
		{ authenticate } as unknown as Dependencies[2],
	);
	return { service, openSession };
}

describe('demo import authorization', () => {
	beforeEach(() => {
		jest.replaceProperty(process, 'env', { ...process.env, NODE_ENV: 'development' });
	});
	afterEach(() => jest.restoreAllMocks());

	it('issues a context for the active demo owner regardless of the display name', async () => {
		const { service } = fixture();
		const result = service.establishDemoImport('synthetic-cookie', 'http://localhost:4001');
		await expect(result).resolves.toMatchObject({
			organizationId: access.organizationId,
			organizationSlug: access.slug,
		});
	});

	it.each([
		{
			overrides: { organizations: [{ ...access, slug: 'another-organization' }] },
			hint: 'Use a session signed in to the active organization with slug akiba-inventory-demo.',
		},
		{
			overrides: { organizations: [{ ...access, status: OrganizationStatus.SUSPENDED }] },
			hint: 'Use a session signed in to the active organization with slug akiba-inventory-demo.',
		},
		{
			overrides: { organizations: [{ ...access, roles: [] }] },
			hint: 'Sign in as the owner of akiba-inventory-demo.',
		},
		{
			overrides: { assurance: 'AAL1' },
			hint: 'Finish onboarding and sign in with MFA before importing.',
		},
	] satisfies { overrides: Partial<OwnerPrincipal>; hint: string }[])(
		'keeps the demo guard and supplies a safe operator hint',
		async ({ overrides, hint }) => {
			const { service } = fixture(overrides);
			const result = service.establishDemoImport('synthetic-cookie', 'http://localhost:4001');
			await expect(result).rejects.toMatchObject({
				publicCode: 'ORGANIZATION_ACCESS_DENIED',
				operatorHint: hint,
			});
		},
	);
});
