import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma, PrismaService, TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import { databaseErrorCode } from '../../../common/errors/database-error-code.js';
import { normalizeEmailIdentity } from '../../../common/identity/email-identity.js';
import { MINIMUM_MFA_PASSWORD_CHARACTERS } from '../../../common/identity/password-policy.js';
import type { EnvironmentVariables } from '../../../config/environment.types.js';
import { ResendEmailService } from '../../../infrastructure/email/resend-email.service.js';
import { recordIdentityEvent } from '../../identity/identity-security.js';
import { PlatformPasswordService } from '../../platform/auth/platform-password.service.js';
import { acceptsBootstrapPassword } from '../../platform/auth/platform-password-policy.js';
import {
	organizationFeatureKeys,
	ROLES_MANAGEMENT_FEATURE,
} from '../../subscriptions/subscription-entitlements.js';
import { OwnerEmailOtpService } from '../auth/owner-email-otp.service.js';
import { OwnerTokenService } from '../auth/owner-token.service.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import type {
	AcceptTeamInvitationDto,
	InviteTeammateDto,
	TeamInvitationDto,
	TeamInvitationsDto,
} from './organization-team.dto.js';

const PAGE_SIZE = 25;
const INVITES_PER_HOUR = 20;
const INVITATION_LIFETIME_MS = 86_400_000;
const TRANSACTION_BUDGET = { maxWait: 5_000, timeout: 10_000 } as const;
interface InvitationProof {
	id: string;
	organizationId: string;
	roleId: string;
	email: string;
	displayName: string;
}

@Injectable()
export class OrganizationTeamInvitationsService {
	constructor(
		private readonly prisma: PrismaService,
		private readonly transactions: TenantTransactionService,
		private readonly config: ConfigService<EnvironmentVariables, true>,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly access: TenantAuthorizationService,
		private readonly tokens: OwnerTokenService,
		private readonly otp: OwnerEmailOtpService,
		private readonly passwords: PlatformPasswordService,
		private readonly email: ResendEmailService,
	) {}

	list(context: TenantSecurityContext, after?: string): Promise<TeamInvitationsDto> {
		this.access.assert(context);
		return this.transactions.run(
			{ organizationId: context.organizationId },
			async (tx) => {
				await this.requireOwner(tx, context);
				const rows = await tx.$queryRaw<TeamInvitationDto[]>`
					SELECT id, role_id AS "roleId", email::text, display_name AS "displayName",
						created_at AS "createdAt", expires_at AS "expiresAt",
						accepted_at AS "acceptedAt", revoked_at AS "revokedAt", CASE
							WHEN status IN ('queued', 'sent') AND expires_at <= now() THEN 'expired'
							ELSE status END AS status
					FROM public.organization_team_invitations
					WHERE organization_id = ${context.organizationId}::uuid
						AND id > ${after ?? '00000000-0000-0000-0000-000000000000'}::uuid
					ORDER BY id LIMIT ${PAGE_SIZE + 1}
				`;
				const items = rows.slice(0, PAGE_SIZE);
				return { items, next: rows.length > PAGE_SIZE ? (items.at(-1)?.id ?? null) : null };
			},
			TRANSACTION_BUDGET,
		);
	}

	async issue(context: TenantSecurityContext, input: InviteTeammateDto, origin: string) {
		this.access.assert(context);
		const email = normalizeEmailIdentity(input.email);
		const displayName = input.displayName.trim();
		if (!email || !displayName || /[\p{Cc}\p{Cs}]/u.test(displayName))
			throw new ApiProblemException('VALIDATION_FAILED');
		const id = randomUUID();
		const code = this.tokens.create();
		const digest = this.tokens.teamInvitationDigest(code);
		const invitation = await this.transactions.run(
			{ organizationId: context.organizationId },
			async (tx) => {
				await this.lockOrganization(tx, context.organizationId);
				await this.requireOwner(tx, context);
				this.requireEnrollment();
				const now = new Date();
				await this.requireRoles(tx, context.organizationId, now);
				const organizationId = context.organizationId;
				const employee = await tx.organizationEmployee.findFirst({
					where: { organizationId, email },
					select: { id: true, displayName: true, phoneNumber: true },
				});
				if (input.employeeId && employee?.id !== input.employeeId)
					throw new ApiProblemException('RESOURCE_NOT_FOUND');
				const membership = await tx.organizationMembership.findFirst({
					where: { organizationId, user: { email } },
					select: { id: true },
				});
				if (membership) throw new ApiProblemException('RESOURCE_CONFLICT');
				const invitationName = employee?.displayName ?? displayName;
				const invitationPhone = employee ? employee.phoneNumber : (input.phoneNumber ?? null);
				const role = await tx.organizationRole.findFirst({
					where: {
						...this.access.resourceWhere(context, input.roleId),
						isSystem: false,
						isActive: true,
						key: { startsWith: 'custom.' },
					},
					select: { authorizationVersion: true },
				});
				if (!role) throw new ApiProblemException('RESOURCE_NOT_FOUND');
				const recent = await tx.$queryRaw<{ id: string }[]>`
					SELECT id FROM public.organization_team_invitations
					WHERE organization_id = ${context.organizationId}::uuid
						AND created_at > ${new Date(now.getTime() - 3_600_000)}
					ORDER BY created_at DESC LIMIT ${INVITES_PER_HOUR}
				`;
				if (recent.length === INVITES_PER_HOUR) throw new ApiProblemException('RATE_LIMITED');
				await tx.$executeRaw`
					UPDATE public.organization_team_invitations SET status = 'expired'
					WHERE organization_id = ${context.organizationId}::uuid AND email = ${email}::citext
						AND status IN ('queued', 'sent') AND expires_at <= ${now}
				`;
				const expiresAt = new Date(now.getTime() + INVITATION_LIFETIME_MS);
				const [created] = await tx.$queryRaw<{ createdAt: Date }[]>`
					INSERT INTO public.organization_team_invitations
						(id, organization_id, role_id, role_version, invited_by_membership_id,
						 email, display_name, phone_number, portal_origin, token_digest, status, expires_at)
					VALUES (${id}::uuid, ${context.organizationId}::uuid, ${input.roleId}::uuid,
						${role.authorizationVersion}, ${context.membershipId}::uuid, ${email}::citext,
						${invitationName}, ${invitationPhone}, ${origin}, ${digest}, 'queued', ${expiresAt})
					ON CONFLICT (organization_id, email) WHERE status IN ('queued', 'sent') DO NOTHING
					RETURNING created_at AS "createdAt"
				`;
				if (!created) throw new ApiProblemException('RESOURCE_CONFLICT');
				return {
					id,
					email,
					displayName: invitationName,
					roleId: input.roleId,
					createdAt: created.createdAt,
					expiresAt,
					acceptedAt: null,
					revokedAt: null,
				};
			},
			TRANSACTION_BUDGET,
		);

		let status: TeamInvitationDto['status'] = 'sent';
		try {
			await this.email.sendOrganizationTeamInvitation(email, origin, code, id);
		} catch {
			status = 'delivery_unconfirmed';
		}

		return this.transactions.run({ organizationId: context.organizationId }, async (tx) => {
			const updated = await tx.$executeRaw`
				UPDATE public.organization_team_invitations SET status = ${status}
				WHERE organization_id = ${context.organizationId}::uuid AND id = ${id}::uuid
					AND status = 'queued'
			`;
			if (updated !== 1) throw new ApiProblemException('RESOURCE_CONFLICT');
			return { ...invitation, status };
		});
	}

	async revoke(context: TenantSecurityContext, id: string): Promise<void> {
		this.access.assert(context);
		await this.transactions.run(
			{ organizationId: context.organizationId },
			async (tx) => {
				await this.lockOrganization(tx, context.organizationId);
				await this.requireOwner(tx, context);
				const changed = await tx.$executeRaw`
				UPDATE public.organization_team_invitations
				SET status = 'revoked', revoked_at = now(),
					revoked_by_membership_id = ${context.membershipId}::uuid
				WHERE id = ${id}::uuid AND organization_id = ${context.organizationId}::uuid
					AND status IN ('queued', 'sent', 'delivery_unconfirmed')
			`;
				if (changed !== 1) throw new ApiProblemException('RESOURCE_NOT_FOUND');
			},
			TRANSACTION_BUDGET,
		);
	}

	async accept(input: AcceptTeamInvitationDto, origin: string, requestId: string): Promise<void> {
		if (!this.tokens.isValid(input.invitationCode))
			throw new ApiProblemException('TEAM_INVITATION_INVALID');
		this.requireEnrollment();
		const digest = this.tokens.teamInvitationDigest(input.invitationCode);
		// The high-entropy proof and bound origin select the tenant before the scoped transaction.
		const [proof] = await this.prisma.$queryRaw<InvitationProof[]>`
			SELECT i.id, i.organization_id AS "organizationId", i.role_id AS "roleId",
				i.email::text, i.display_name AS "displayName"
			FROM public.organization_team_invitations i
			JOIN public.organizations o ON o.id = i.organization_id
			WHERE i.token_digest = ${digest} AND i.portal_origin = ${origin} AND i.status = 'sent'
				AND i.expires_at > now() AND o.status = 'active'
		`;
		if (!proof) throw new ApiProblemException('TEAM_INVITATION_INVALID');

		const password = Buffer.from(input.password, 'utf8');
		try {
			if (!acceptsBootstrapPassword(password, proof.email, MINIMUM_MFA_PASSWORD_CHARACTERS))
				throw new ApiProblemException('PASSWORD_POLICY_VIOLATION');
			const passwordHash = await this.passwords.hashForMfaEnrollment(password);
			await this.acceptInTransaction(proof, digest, origin, passwordHash, requestId);
		} catch (error: unknown) {
			if (databaseErrorCode(error) === 'P2002')
				throw new ApiProblemException('TEAM_INVITATION_INVALID');
			throw error;
		} finally {
			password.fill(0);
		}
	}

	private async acceptInTransaction(
		proof: InvitationProof,
		digest: string,
		origin: string,
		passwordHash: string,
		requestId: string,
	): Promise<void> {
		const { organizationId } = proof;
		await this.transactions.run(
			{ organizationId },
			async (tx) => {
				await this.lockOrganization(tx, organizationId, 'TEAM_INVITATION_INVALID');
				const now = new Date();
				await this.requireRoles(tx, organizationId, now, 'TEAM_INVITATION_INVALID');
				const [eligible] = await tx.$queryRaw<
					{ issuerMembershipId: string; issuerUserId: string; phoneNumber: string | null }[]
				>`
				SELECT m.id AS "issuerMembershipId", u.id AS "issuerUserId", i.phone_number AS "phoneNumber"
				FROM public.organization_team_invitations i
				JOIN public.organization_roles r ON r.id = i.role_id AND r.organization_id = i.organization_id
				JOIN public.organization_memberships m ON m.id = i.invited_by_membership_id
					AND m.organization_id = i.organization_id
				JOIN public.users u ON u.id = m.user_id
				JOIN public.password_credentials c ON c.user_id = u.id AND c.disabled_at IS NULL
				WHERE i.id = ${proof.id}::uuid AND i.organization_id = ${organizationId}::uuid
					AND i.token_digest = ${digest} AND i.portal_origin = ${origin}
					AND i.status = 'sent' AND i.expires_at > ${now}
					AND r.authorization_version = i.role_version AND r.is_active AND NOT r.is_system
					AND m.status = 'active' AND u.status = 'active' AND u.email_verified_at IS NOT NULL
					AND EXISTS (
						SELECT 1 FROM public.organization_membership_roles mr
						JOIN public.organization_roles owner ON owner.id = mr.organization_role_id
							AND owner.organization_id = mr.organization_id
						WHERE mr.organization_id = i.organization_id AND mr.organization_membership_id = m.id
							AND owner.is_system AND owner.is_active AND owner.key = 'owner'
					)
			`;
				if (!eligible) throw new ApiProblemException('TEAM_INVITATION_INVALID');
				const employee = await tx.organizationEmployee.findFirst({
					where: { organizationId, email: proof.email },
					select: { id: true, displayName: true, phoneNumber: true },
				});
				const user = await tx.user.create({
					data: {
						email: proof.email,
						displayName: employee?.displayName ?? proof.displayName,
						status: 'ACTIVE',
						emailVerifiedAt: now,
						passwordCredential: {
							create: { passwordHash, normalization: 'nfc', passwordChangedAt: now },
						},
					},
					select: { id: true, identityVersion: true },
				});
				const member = await tx.organizationMembership.create({
					data: {
						id: employee?.id,
						organizationId,
						userId: user.id,
						phoneNumber: employee ? employee.phoneNumber : eligible.phoneNumber,
						status: 'ACTIVE',
						activatedAt: now,
					},
					select: { id: true },
				});
				await tx.organizationMembershipRole.create({
					data: {
						organizationId,
						organizationMembershipId: member.id,
						organizationRoleId: proof.roleId,
					},
				});
				await tx.organizationAuthorizationAuditEvent.create({
					data: {
						organizationId,
						actorMembershipId: eligible.issuerMembershipId,
						actorUserId: eligible.issuerUserId,
						targetMembershipId: member.id,
						targetRoleId: proof.roleId,
						action: 'role_assigned',
						requestId,
					},
				});
				const consumed = await tx.$executeRaw`
				UPDATE public.organization_team_invitations
				SET status = 'accepted', accepted_at = ${now}, accepted_membership_id = ${member.id}::uuid,
					phone_number = NULL
				WHERE id = ${proof.id}::uuid AND organization_id = ${organizationId}::uuid
					AND status = 'sent' AND expires_at > ${now}
			`;
				if (consumed !== 1) throw new ApiProblemException('TEAM_INVITATION_INVALID');
				if (employee) {
					await tx.organizationEmployee.deleteMany({ where: { organizationId, id: employee.id } });
				}
				const actor = { actorKind: 'enrollment' as const, actorUserId: user.id, requestId };
				for (const action of ['identity_created', 'email_verified', 'password_created'] as const) {
					await recordIdentityEvent(tx, actor, {
						userId: user.id,
						action,
						identityVersion: user.identityVersion,
						...(action === 'password_created' ? { credentialVersion: 1 } : {}),
					});
				}
			},
			TRANSACTION_BUDGET,
		);
	}

	private async requireOwner(tx: Prisma.TransactionClient, context: TenantSecurityContext) {
		const grants = await this.authorization.effectiveInTransaction(tx, context);
		if (!grants.has(ORGANIZATION_PERMISSION.rolesSystem))
			throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
	}

	private requireEnrollment(): void {
		if (!this.config.get('ORGANIZATION_ROLES_WRITES_ENABLED', { infer: true }))
			throw new ApiProblemException('ORGANIZATION_ROLE_WRITES_UNAVAILABLE');
		this.otp.assertEnabled();
	}

	private async requireRoles(
		tx: Prisma.TransactionClient,
		organizationId: string,
		now: Date,
		error:
			| 'ORGANIZATION_ROLES_NOT_ENTITLED'
			| 'TEAM_INVITATION_INVALID' = 'ORGANIZATION_ROLES_NOT_ENTITLED',
	) {
		const features = await organizationFeatureKeys(tx, organizationId, now);
		if (!features.includes(ROLES_MANAGEMENT_FEATURE)) throw new ApiProblemException(error);
	}

	private async lockOrganization(
		tx: Prisma.TransactionClient,
		id: string,
		error: 'ORGANIZATION_UNAVAILABLE' | 'TEAM_INVITATION_INVALID' = 'ORGANIZATION_UNAVAILABLE',
	) {
		const [organization] = await tx.$queryRaw<{ id: string }[]>`
			SELECT id FROM public.organizations WHERE id = ${id}::uuid AND status = 'active' FOR UPDATE
		`;
		if (!organization) throw new ApiProblemException(error);
	}
}
