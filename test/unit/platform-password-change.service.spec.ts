import { jest } from '@jest/globals';
import { PlatformStaffStatus, UserStatus } from '@nexcoderw/akiba-db';

import type { PlatformPrincipal } from '../../src/modules/platform/auth/platform-auth.types.js';
import { PlatformPasswordChangeService } from '../../src/modules/platform/auth/platform-password-change.service.js';

const now = new Date('2026-12-20T12:00:00Z');
const started = new Date('2026-12-20T11:00:00Z');
const expires = new Date('2026-12-20T13:00:00Z');
const principal: PlatformPrincipal = {
	sessionId: '11111111-1111-4111-8111-111111111111',
	platformStaffId: '22222222-2222-4222-8222-222222222222',
	userId: '33333333-3333-4333-8333-333333333333',
	authenticationMethod: 'totp',
	displayName: 'Fictional administrator',
	email: 'admin@example.com',
	expiresAt: expires,
	roles: ['platform.owner'],
	permissions: ['platform.dashboard.read'],
};
const requestId = 'req_44444444-4444-4444-8444-444444444444';
const input = {
	currentPassword: 'current fictional password',
	newPassword: 'new fictional passphrase',
	confirmPassword: 'new fictional passphrase',
	totpCode: '012345',
};

function fixture() {
	const credential = {
		passwordHash: 'synthetic-old-hash',
		normalization: 'nfc',
		version: 3,
		disabledAt: null,
		passwordChangedAt: started,
	};
	const write = () =>
		jest.fn<(args: unknown) => Promise<{ count: number }>>().mockResolvedValue({ count: 1 });
	const consumeTotp = write();
	const updatePassword = write();
	const revokePlatform = write();
	const revokeOwner = write();
	const revokeChallenges = write();
	const audit = jest.fn<(args: unknown) => Promise<{ id: string }>>().mockResolvedValue({
		id: 'synthetic-audit-id',
	});
	const tx = {
		$queryRaw: jest.fn<() => Promise<{ now: Date }[]>>().mockResolvedValue([{ now }]),
		platformAdminSession: {
			findUnique: jest.fn(() => Promise.resolve({
				platformStaffId: principal.platformStaffId,
				authenticationMethod: 'totp',
				createdAt: started,
				expiresAt: expires,
				idleExpiresAt: expires,
				mfaVerifiedAt: started,
				revokedAt: null,
				mfaVersion: 2,
				platformStaff: {
					userId: principal.userId,
					status: PlatformStaffStatus.ACTIVE,
					mfaVersion: 2,
					roles: [{ platformRole: { key: 'platform.owner', isSystem: true, permissions: [] } }],
					user: {
						status: UserStatus.ACTIVE,
						email: principal.email,
						emailVerifiedAt: started,
						passwordCredential: credential,
					},
					totpCredential: {
						id: 'synthetic-factor',
						version: 1,
						disabledAt: null,
						verifiedAt: started,
					},
				},
			})),
			updateMany: revokePlatform,
		},
		platformTotpCredential: { updateMany: consumeTotp },
		user: { update: jest.fn(() => Promise.resolve({ identityVersion: 8 })) },
		passwordCredential: { updateMany: updatePassword },
		ownerSession: { updateMany: revokeOwner },
		platformMfaChallenge: { updateMany: revokeChallenges },
		organizationOwnerEnrollmentChallenge: { updateMany: write() },
		userEmailVerificationChallenge: { updateMany: write() },
		identitySecurityAuditEvent: { create: audit },
	};
	const transaction = jest.fn((run: (client: typeof tx) => Promise<void>) => run(tx));
	const verifyPassword = jest.fn<() => Promise<boolean>>().mockResolvedValue(true);
	const verifyTotp = jest.fn<() => { timeStep: bigint } | null>().mockReturnValue({ timeStep: 10n });
	type Dependencies = ConstructorParameters<typeof PlatformPasswordChangeService>;
	const service = new PlatformPasswordChangeService(
		{
			passwordCredential: { findUnique: jest.fn(() => Promise.resolve(credential)) },
			$transaction: transaction,
		} as unknown as Dependencies[0],
		{
			verify: verifyPassword,
			hash: jest.fn(() => Promise.resolve('synthetic-new-hash')),
		} as unknown as Dependencies[1],
		{ verify: verifyTotp } as unknown as Dependencies[2],
	);
	return {
		service,
		transaction,
		verifyPassword,
		verifyTotp,
		consumeTotp,
		updatePassword,
		revokePlatform,
		revokeOwner,
		revokeChallenges,
		audit,
	};
}

describe('platform password changes', () => {
	it('updates the signed-in identity, revokes its sessions and records the audit event', async () => {
		const {
			service,
			updatePassword,
			revokeOwner,
			revokePlatform,
			revokeChallenges,
			audit,
			transaction,
		} = fixture();
		await service.change(principal, input, requestId);
		expect(transaction).toHaveBeenCalledTimes(1);
		expect(updatePassword.mock.calls[0]?.[0]).toMatchObject({
			where: { userId: principal.userId, version: 3 },
			data: { passwordHash: 'synthetic-new-hash', version: { increment: 1 } },
		});
		expect(revokePlatform.mock.calls[0]?.[0]).toMatchObject({
			where: { platformStaff: { userId: principal.userId }, revokedAt: null },
		});
		expect(revokeOwner.mock.calls[0]?.[0]).toMatchObject({
			where: { userId: principal.userId, revokedAt: null },
		});
		expect(revokeChallenges).toHaveBeenCalledTimes(1);
		expect(audit.mock.calls[0]?.[0]).toMatchObject({
			data: {
				action: 'password_changed',
				actorPlatformStaffId: principal.platformStaffId,
				requestId,
			},
		});
	});

	it('stops before writing when the confirmation or current password is incorrect', async () => {
		const { service, transaction, verifyPassword } = fixture();
		await expect(
			service.change(principal, { ...input, confirmPassword: 'different confirmation' }, requestId),
		).rejects.toMatchObject({ publicCode: 'VALIDATION_FAILED' });
		verifyPassword.mockResolvedValue(false);
		await expect(service.change(principal, input, requestId)).rejects.toMatchObject({
			publicCode: 'AUTH_REAUTHENTICATION_REQUIRED',
		});
		expect(transaction).not.toHaveBeenCalled();
	});

	it.each(['invalid', 'replayed'])('rejects an %s code before updating the password', async (kind) => {
		const { service, verifyTotp, consumeTotp, updatePassword, revokePlatform } = fixture();
		if (kind === 'invalid') verifyTotp.mockReturnValue(null);
		else consumeTotp.mockResolvedValue({ count: 0 });
		await expect(service.change(principal, input, requestId)).rejects.toMatchObject({
			publicCode: 'AUTH_REAUTHENTICATION_REQUIRED',
		});
		expect(updatePassword).not.toHaveBeenCalled();
		expect(revokePlatform).not.toHaveBeenCalled();
	});
});
