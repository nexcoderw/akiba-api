import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
	OrganizationMembershipStatus,
	TenantTransactionService,
	type Prisma,
} from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import {
	CloudinaryTeamPhotosService,
	MAX_TEAM_PHOTO_BYTES,
} from '../../../infrastructure/media/cloudinary-team-photos.service.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import type { UpdateTeamProfileDto } from './organization-team.dto.js';

const BUDGET = { maxWait: 5_000, timeout: 10_000 } as const;

export interface TeamPhotoFile {
	mimetype: string;
	buffer: Buffer;
}

@Injectable()
export class OrganizationTeamProfileService {
	constructor(
		private readonly access: TenantAuthorizationService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly transactions: TenantTransactionService,
		private readonly photos: CloudinaryTeamPhotosService,
	) {}

	async update(
		context: TenantSecurityContext,
		id: string,
		input: UpdateTeamProfileDto,
		file?: TeamPhotoFile,
	): Promise<void> {
		const where = this.access.resourceWhere(context, id);
		const version = Number(input.expectedVersion);
		if (!Number.isSafeInteger(version) || version < 1 || version > 2_147_483_646)
			throw new ApiProblemException('VALIDATION_FAILED');

		const displayName = input.displayName?.trim();
		if (displayName !== undefined && (!displayName || /[\p{Cc}\p{Cs}]/u.test(displayName)))
			throw new ApiProblemException('VALIDATION_FAILED');

		const removePhoto = input.removePhoto === 'true';
		if (
			file &&
			(removePhoto ||
				file.mimetype !== 'image/jpeg' ||
				file.buffer.length < 4 ||
				file.buffer.length > MAX_TEAM_PHOTO_BYTES ||
				file.buffer[0] !== 0xff ||
				file.buffer[1] !== 0xd8 ||
				file.buffer[2] !== 0xff)
		)
			throw new ApiProblemException('VALIDATION_FAILED');

		const scope = { organizationId: context.organizationId };
		const publicId = file ? `team-${randomUUID()}` : undefined;
		if (file && publicId) {
			if (!this.photos.isConfigured()) throw new ApiProblemException('SERVICE_UNAVAILABLE');
			await this.transactions.run(
				scope,
				async (tx) => {
					await this.assertEditable(tx, context, id, version);
					// If upload completes after the request fails, this reservation still gets cleaned up.
					await tx.$executeRaw`
					INSERT INTO public.team_photo_cleanup (public_id, organization_id, available_at)
					VALUES (${publicId}, ${context.organizationId}::uuid, now() + interval '5 minutes')
				`;
				},
				BUDGET,
			);
			await this.photos.upload(publicId, file.buffer);
		}

		await this.transactions.run(
			scope,
			async (tx) => {
				await this.assertEditable(tx, context, id, version);
				if (publicId) {
					const attached = await tx.$executeRaw`
					DELETE FROM public.team_photo_cleanup WHERE public_id = ${publicId}
						AND organization_id = ${context.organizationId}::uuid
						AND attempts = 0 AND available_at > clock_timestamp()
				`;
					if (attached !== 1) throw new ApiProblemException('PRECONDITION_FAILED');
				}
				const changed = await tx.organizationMembership.updateMany({
					where: { ...where, authorizationVersion: version },
					data: {
						displayName,
						phoneNumber: input.phoneNumber || null,
						photoPublicId: removePhoto ? null : publicId,
						authorizationVersion: { increment: 1 },
					},
				});
				if (changed.count !== 1) throw new ApiProblemException('PRECONDITION_FAILED');

				await tx.organizationAuthorizationAuditEvent.create({
					data: {
						organizationId: context.organizationId,
						actorMembershipId: context.membershipId,
						actorUserId: context.userId,
						targetMembershipId: id,
						action: 'member_profile_changed',
						requestId: context.requestId,
					},
				});
			},
			BUDGET,
		);
	}

	async download(context: TenantSecurityContext, id: string): Promise<Buffer> {
		const where = this.access.resourceWhere(context, id);
		const photo = await this.transactions.run(
			{ organizationId: context.organizationId },
			async (tx) => {
				const permissions = await this.authorization.effectiveInTransaction(tx, context);
				if (!permissions.has(ORGANIZATION_PERMISSION.membersRead))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				return tx.organizationMembership.findFirst({
					where: {
						...where,
						status: {
							in: [OrganizationMembershipStatus.ACTIVE, OrganizationMembershipStatus.SUSPENDED],
						},
					},
					select: { photoPublicId: true },
				});
			},
			BUDGET,
		);
		if (!photo?.photoPublicId) throw new ApiProblemException('RESOURCE_NOT_FOUND');
		return this.photos.download(photo.photoPublicId);
	}

	private async assertEditable(
		tx: Prisma.TransactionClient,
		context: TenantSecurityContext,
		id: string,
		version: number,
	): Promise<void> {
		const [organization] = await tx.$queryRaw<{ id: string }[]>`
			SELECT id FROM public.organizations
			WHERE id = ${context.organizationId}::uuid AND status = 'active' FOR UPDATE
		`;
		if (!organization) throw new ApiProblemException('ORGANIZATION_UNAVAILABLE');
		const grants = await this.authorization.effectiveInTransaction(tx, context);
		if (!grants.has(ORGANIZATION_PERMISSION.rolesSystem))
			throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
		const member = await tx.organizationMembership.findFirst({
			where: {
				...this.access.resourceWhere(context, id),
				authorizationVersion: version,
				status: {
					in: [OrganizationMembershipStatus.ACTIVE, OrganizationMembershipStatus.SUSPENDED],
				},
				roles: { none: { organizationRole: { isSystem: true } } },
			},
			select: { id: true },
		});
		if (!member) throw new ApiProblemException('PRECONDITION_FAILED');
	}
}
