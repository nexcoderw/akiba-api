import { Injectable } from '@nestjs/common';
import { PlatformStaffStatus, Prisma, PrismaService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import { accountCanAuthenticate } from '../../../common/identity/account-state.policy.js';
import {
	acceptsPasswordCreation,
	normalizeNewPassword,
} from '../../../common/identity/password-policy.js';
import {
	IDENTITY_TRANSACTION,
	lockIdentity,
	recordIdentityEvent,
	revokeIdentityAuthentication,
} from '../../identity/identity-security.js';
import type { PlatformPasswordChangeDto } from './dto/platform-password-change.dto.js';
import type { PlatformPrincipal } from './platform-auth.types.js';
import { PlatformPasswordService } from './platform-password.service.js';
import { effectivePlatformPermissions } from './platform-permission-policy.js';
import { PlatformTotpService } from './platform-totp.service.js';

@Injectable()
export class PlatformPasswordChangeService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly passwords: PlatformPasswordService,
		private readonly totp: PlatformTotpService,
	) {}

	async change(
		principal: PlatformPrincipal,
		input: PlatformPasswordChangeDto,
		requestId: string,
	): Promise<void> {
		if (principal.authenticationMethod !== 'totp') {
			throw new ApiProblemException('ACCESS_DENIED');
		}
		if (
			input.newPassword.normalize('NFC') !== input.confirmPassword.normalize('NFC') ||
			input.totpCode.length !== 6 ||
			!/^[0-9]{6}$/u.test(input.totpCode)
		) {
			throw new ApiProblemException('VALIDATION_FAILED');
		}
		const normalized = normalizeNewPassword(input.newPassword);
		if (normalized === null) throw new ApiProblemException('PASSWORD_POLICY_VIOLATION');
		const secret = Buffer.from(normalized, 'utf8');
		const { userId, platformStaffId, sessionId } = principal;
		try {
			const credential = await this.prisma.passwordCredential.findUnique({ where: { userId } });
			if (
				credential?.disabledAt !== null ||
				!(await this.passwords.verify(
					credential.passwordHash,
					input.currentPassword,
					credential.normalization,
				))
			) {
				throw new ApiProblemException('AUTH_REAUTHENTICATION_REQUIRED');
			}
			if (normalized === input.currentPassword.normalize('NFC')) {
				throw new ApiProblemException('PASSWORD_POLICY_VIOLATION');
			}
			// The adaptive hash runs outside the transaction. Revalidate the credential under lock.
			const passwordHash = await this.passwords.hash(secret);
			await this.prisma.$transaction(
				async (tx) => {
					await lockIdentity(tx, userId);
					await tx.$queryRaw`SELECT id FROM public.platform_staff WHERE id = ${platformStaffId}::uuid FOR UPDATE`;
					await tx.$queryRaw`SELECT id FROM public.platform_admin_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
					const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
					if (!clock) throw new ApiProblemException('SERVICE_UNAVAILABLE');
					const { now } = clock;
					const session = await tx.platformAdminSession.findUnique({
						where: { id: sessionId },
						include: {
							platformStaff: {
								include: {
									user: { include: { passwordCredential: true } },
									totpCredential: true,
									roles: {
										include: {
											platformRole: {
												include: { permissions: { include: { platformPermission: true } } },
											},
										},
									},
								},
							},
						},
					});
					if (
						!session ||
						session.platformStaffId !== platformStaffId ||
						session.platformStaff.userId !== userId ||
						session.authenticationMethod !== 'totp' ||
						session.revokedAt !== null ||
						session.expiresAt <= now ||
						session.idleExpiresAt <= now ||
						session.mfaVerifiedAt > now ||
						session.mfaVersion !== session.platformStaff.mfaVersion ||
						session.platformStaff.status !== PlatformStaffStatus.ACTIVE ||
						effectivePlatformPermissions(session.platformStaff.roles).length === 0
					) {
						throw new ApiProblemException('UNAUTHENTICATED');
					}
					const { user, totpCredential: factor } = session.platformStaff;
					const current = user.passwordCredential;
					if (
						!accountCanAuthenticate(user.status, user.emailVerifiedAt) ||
						current?.disabledAt !== null ||
						current.version !== credential.version ||
						current.passwordHash !== credential.passwordHash ||
						current.passwordChangedAt > session.createdAt
					) {
						throw new ApiProblemException('UNAUTHENTICATED');
					}
					if (!acceptsPasswordCreation(secret, user.email)) {
						throw new ApiProblemException('PASSWORD_POLICY_VIOLATION');
					}
					if (!factor || factor.disabledAt !== null || factor.verifiedAt === null) {
						throw new ApiProblemException('AUTH_REAUTHENTICATION_REQUIRED');
					}
					const step = this.totp.verify(factor, input.totpCode, now);
					if (!step) throw new ApiProblemException('AUTH_REAUTHENTICATION_REQUIRED');
					const consumed = await tx.platformTotpCredential.updateMany({
						where: {
							id: factor.id,
							platformStaffId,
							version: factor.version,
							disabledAt: null,
							verifiedAt: { not: null },
							OR: [
								{ lastAcceptedTimeStep: null },
								{ lastAcceptedTimeStep: { lt: step.timeStep } },
							],
						},
						data: { lastAcceptedTimeStep: step.timeStep, lastUsedAt: now },
					});
					if (consumed.count !== 1) {
						throw new ApiProblemException('AUTH_REAUTHENTICATION_REQUIRED');
					}
					const changedAt = new Date(
						Math.max(now.getTime(), current.passwordChangedAt.getTime() + 1),
					);
					const identity = await tx.user.update({
						where: { id: userId },
						data: { identityVersion: { increment: 1 } },
						select: { identityVersion: true },
					});
					const updated = await tx.passwordCredential.updateMany({
						where: { userId, version: current.version, disabledAt: null },
						data: {
							passwordHash,
							normalization: 'nfc',
							passwordChangedAt: changedAt,
							version: { increment: 1 },
						},
					});
					if (updated.count !== 1) throw new ApiProblemException('UNAUTHENTICATED');
					await revokeIdentityAuthentication(tx, userId, changedAt);
					await recordIdentityEvent(
						tx,
						{ actorKind: 'platform', actorPlatformStaffId: platformStaffId, requestId },
						{
							userId,
							identityVersion: identity.identityVersion,
							credentialVersion: current.version + 1,
							action: 'password_changed',
						},
					);
				},
				{ ...IDENTITY_TRANSACTION, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
			);
		} catch (error: unknown) {
			if (error instanceof ApiProblemException) throw error;
			throw new ApiProblemException('SERVICE_UNAVAILABLE', [], error);
		} finally {
			secret.fill(0);
		}
	}
}
