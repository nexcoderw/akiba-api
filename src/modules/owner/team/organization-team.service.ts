import { Injectable } from '@nestjs/common';
import {
	OrganizationMembershipStatus,
	TenantTransactionService,
	type Prisma,
} from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import { normalizeEmailIdentity } from '../../../common/identity/email-identity.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import type {
	CreateTeamEmployeeDto,
	TeamMemberDto,
	TeamMembersDto,
	UpdateTeamEmployeeDto,
} from './organization-team.dto.js';

const PAGE_SIZE = 25;
const BUDGET = { maxWait: 5_000, timeout: 10_000 };

@Injectable()
export class OrganizationTeamService {
	constructor(
		private readonly access: TenantAuthorizationService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly transactions: TenantTransactionService,
	) {}

	list(context: TenantSecurityContext, after?: string): Promise<TeamMembersDto> {
		this.access.assert(context);
		return this.transactions.run(
			{ organizationId: context.organizationId },
			async (tx) => {
				const permissions = await this.authorization.effectiveInTransaction(tx, context);
				if (!permissions.has(ORGANIZATION_PERMISSION.membersRead))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				const rows = await tx.organizationMembership.findMany({
					where: {
						organizationId: context.organizationId,
						status: { not: OrganizationMembershipStatus.PENDING },
						id: after === undefined ? undefined : { gt: after },
					},
					orderBy: { id: 'asc' },
					take: PAGE_SIZE + 1,
					select: {
						id: true,
						status: true,
						authorizationVersion: true,
						displayName: true,
						phoneNumber: true,
						photoPublicId: true,
						user: { select: { email: true, displayName: true } },
						roles: {
							where: { organizationRole: { key: 'owner', isSystem: true, isActive: true } },
							take: 1,
							select: { organizationRoleId: true },
						},
					},
				});
				const employees = await tx.organizationEmployee.findMany({
					where: { organizationId: context.organizationId, id: after ? { gt: after } : undefined },
					orderBy: { id: 'asc' },
					take: PAGE_SIZE + 1,
					select: { id: true, email: true, displayName: true, phoneNumber: true, version: true },
				});
				const members: TeamMemberDto[] = rows.map((row) => ({
					id: row.id,
					status: row.status,
					version: row.authorizationVersion,
					email: row.user.email,
					displayName: row.displayName ?? row.user.displayName,
					isOwner: row.roles.length > 0,
					phoneNumber: row.phoneNumber,
					hasPhoto: row.photoPublicId !== null,
				}));
				for (const employee of employees) {
					members.push({ ...employee, status: 'DIRECTORY_ONLY', isOwner: false, hasPhoto: false });
				}
				members.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
				const items = members.slice(0, PAGE_SIZE);
				return { items, next: members.length > PAGE_SIZE ? (items.at(-1)?.id ?? null) : null };
			},
			{ ...BUDGET, isolationLevel: 'RepeatableRead' },
		);
	}

	async addEmployee(context: TenantSecurityContext, input: CreateTeamEmployeeDto): Promise<void> {
		const email = normalizeEmailIdentity(input.email);
		const displayName = this.employeeName(input.displayName);
		if (!email) throw new ApiProblemException('VALIDATION_FAILED');
		await this.changeEmployee(context, async (tx) => {
			const organizationId = context.organizationId;
			const membership = await tx.organizationMembership.findFirst({
				where: { organizationId, user: { email } },
				select: { id: true },
			});
			const existing = await tx.organizationEmployee.findFirst({
				where: { organizationId, email },
				select: { id: true },
			});
			if (membership || existing) throw new ApiProblemException('RESOURCE_CONFLICT');
			await tx.organizationEmployee.create({
				data: { organizationId, email, displayName, phoneNumber: input.phoneNumber ?? null },
			});
		});
	}

	async updateEmployee(
		context: TenantSecurityContext,
		id: string,
		input: UpdateTeamEmployeeDto,
	): Promise<void> {
		const displayName = this.employeeName(input.displayName);
		await this.changeEmployee(context, async (tx) => {
			const changed = await tx.organizationEmployee.updateMany({
				where: { ...this.access.resourceWhere(context, id), version: input.expectedVersion },
				data: { displayName, phoneNumber: input.phoneNumber ?? null, version: { increment: 1 } },
			});
			if (changed.count !== 1) throw new ApiProblemException('PRECONDITION_FAILED');
		});
	}

	async removeEmployee(context: TenantSecurityContext, id: string): Promise<void> {
		await this.changeEmployee(context, async (tx) => {
			const where = this.access.resourceWhere(context, id);
			const employee = await tx.organizationEmployee.findFirst({ where, select: { email: true } });
			if (!employee) throw new ApiProblemException('RESOURCE_NOT_FOUND');
			const invitation = await tx.organizationTeamInvitation.findFirst({
				where: {
					organizationId: context.organizationId,
					email: employee.email,
					status: { in: ['queued', 'sent', 'delivery_unconfirmed'] },
					expiresAt: { gt: new Date() },
				},
				select: { id: true },
			});
			if (invitation) throw new ApiProblemException('RESOURCE_CONFLICT');
			await tx.organizationEmployee.deleteMany({ where });
		});
	}

	private employeeName(value: string): string {
		const name = value.trim();
		if (!name || /[\p{Cc}\p{Cs}]/u.test(name)) throw new ApiProblemException('VALIDATION_FAILED');
		return name;
	}

	private async changeEmployee(
		context: TenantSecurityContext,
		work: (tx: Prisma.TransactionClient) => Promise<void>,
	): Promise<void> {
		this.access.assert(context);
		await this.transactions.run(
			{ organizationId: context.organizationId },
			async (tx) => {
				const [organization] = await tx.$queryRaw<{ id: string }[]>`
				SELECT id FROM public.organizations
				WHERE id = ${context.organizationId}::uuid AND status = 'active' FOR UPDATE
			`;
				if (!organization) throw new ApiProblemException('ORGANIZATION_UNAVAILABLE');
				const permissions = await this.authorization.effectiveInTransaction(tx, context);
				if (!permissions.has(ORGANIZATION_PERMISSION.rolesSystem))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				await work(tx);
			},
			BUDGET,
		);
	}
}
