import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma, PrismaService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import type {
	AssignSubscriptionDto,
	CreateSubscriptionPlanDto,
	CreateSubscriptionVersionDto,
	SubscriptionAuditDto,
	SubscriptionCatalogDto,
	SubscriptionDraftDto,
	SubscriptionFeatureDto,
	SubscriptionHistoryDto,
	SubscriptionImpactDto,
	SubscriptionVersionDto,
	UpdateSubscriptionDraftDto,
} from './subscription-contracts.js';
import {
	activeSubscription,
	ROLES_MANAGEMENT_FEATURE,
	subscriptionHistory,
} from '../../subscriptions/subscription-entitlements.js';
import { subscriptionImpact } from './subscription-downgrade.js';

export const SUBSCRIPTION_PAGE_SIZE = 25;
const transactionOptions = { maxWait: 5000, timeout: 10000 };
const versions = Prisma.sql`
	SELECT v.id, v.plan_id AS "planId", p.slug, v.version, v.revision, v.name, v.description,
		v.published_at AS "publishedAt",
		NOT EXISTS (SELECT 1 FROM public.platform_subscription_plan_versions newer
			WHERE newer.plan_id = v.plan_id AND newer.version > v.version) AS "isLatest",
		ARRAY(SELECT f.feature_key FROM public.platform_subscription_plan_features f
			WHERE f.plan_version_id = v.id ORDER BY f.feature_key) AS "featureKeys"
	FROM public.platform_subscription_plan_versions v
	JOIN public.platform_subscription_plans p ON p.id = v.plan_id
`;

interface AuditActor {
	platformStaffId: string;
	requestId: string;
}

@Injectable()
export class PlatformSubscriptionsService {
	constructor(private readonly prisma: PrismaService) {}

	async catalog(page: number, published: boolean): Promise<SubscriptionCatalogDto> {
		const [features, list] = await Promise.all([
			this.prisma.$queryRaw<SubscriptionFeatureDto[]>`
				SELECT key, name, description FROM public.platform_subscription_features ORDER BY name, key LIMIT 100
			`,
			this.prisma.$queryRaw<SubscriptionVersionDto[]>`
				${versions}
				WHERE (NOT ${published} OR v.published_at IS NOT NULL)
				ORDER BY p.slug, v.version DESC
				LIMIT ${SUBSCRIPTION_PAGE_SIZE + 1} OFFSET ${(page - 1) * SUBSCRIPTION_PAGE_SIZE}
			`,
		]);
		return {
			features,
			versions: list.slice(0, SUBSCRIPTION_PAGE_SIZE),
			hasMore: list.length > SUBSCRIPTION_PAGE_SIZE,
		};
	}

	createPlan(input: CreateSubscriptionPlanDto, actor: AuditActor): Promise<SubscriptionVersionDto> {
		return this.prisma.$transaction(async (tx) => {
			const id = randomUUID();
			const created = await tx.$executeRaw`
				INSERT INTO public.platform_subscription_plans (id, slug)
				VALUES (${id}::uuid, ${input.slug}) ON CONFLICT (slug) DO NOTHING
			`;
			if (created !== 1) throw new ApiProblemException('RESOURCE_CONFLICT');
			return this.insertDraft(tx, id, 1, input, actor);
		}, transactionOptions);
	}

	createVersion(
		planId: string,
		input: CreateSubscriptionVersionDto,
		actor: AuditActor,
	): Promise<SubscriptionVersionDto> {
		return this.prisma.$transaction(async (tx) => {
			const [plan] = await tx.$queryRaw<{ id: string }[]>`
				SELECT id FROM public.platform_subscription_plans WHERE id = ${planId}::uuid FOR UPDATE
			`;
			if (!plan) throw new ApiProblemException('RESOURCE_NOT_FOUND');
			const [latest] = await tx.$queryRaw<{ version: number; publishedAt: Date | null }[]>`
				SELECT version, published_at AS "publishedAt"
				FROM public.platform_subscription_plan_versions WHERE plan_id = ${planId}::uuid
				ORDER BY version DESC LIMIT 1
			`;
			if (!latest?.publishedAt || latest.version !== input.expectedVersion)
				throw new ApiProblemException('RESOURCE_CONFLICT');
			return this.insertDraft(tx, planId, latest.version + 1, input, actor);
		}, transactionOptions);
	}

	saveDraft(
		id: string,
		input: UpdateSubscriptionDraftDto,
		actor: AuditActor,
	): Promise<SubscriptionVersionDto> {
		return this.prisma.$transaction(async (tx) => {
			const changed = await tx.$executeRaw`
				UPDATE public.platform_subscription_plan_versions
				SET name = ${validName(input)}, description = ${input.description.trim()}, revision = revision + 1
				WHERE id = ${id}::uuid AND published_at IS NULL AND revision = ${input.expectedRevision}
			`;
			if (changed !== 1) throw new ApiProblemException('RESOURCE_CONFLICT');
			await this.replaceFeatures(tx, id, input.featureKeys);
			await writeAudit(tx, actor, 'draft_updated', id);
			return readVersion(tx, id);
		}, transactionOptions);
	}

	publish(id: string, revision: number, actor: AuditActor): Promise<SubscriptionVersionDto> {
		return this.prisma.$transaction(async (tx) => {
			const changed = await tx.$executeRaw`
				UPDATE public.platform_subscription_plan_versions
				SET published_at = clock_timestamp(), revision = revision + 1
				WHERE id = ${id}::uuid AND published_at IS NULL AND revision = ${revision}
			`;
			if (changed !== 1) throw new ApiProblemException('RESOURCE_CONFLICT');
			await writeAudit(tx, actor, 'version_published', id);
			return readVersion(tx, id);
		}, transactionOptions);
	}

	async history(organizationId: string, page: number): Promise<SubscriptionHistoryDto> {
		return this.prisma.$transaction(
			async (tx) => {
				const [organization] = await tx.$queryRaw<{ id: string; now: Date }[]>`
				SELECT id, clock_timestamp() AS now FROM public.organizations WHERE id = ${organizationId}::uuid
			`;
				if (!organization) throw new ApiProblemException('RESOURCE_NOT_FOUND');
				const current = await activeSubscription(tx, organization.id, organization.now);
				const offset = (page - 1) * SUBSCRIPTION_PAGE_SIZE;
				const list = await subscriptionHistory(
					tx,
					organization.id,
					offset,
					SUBSCRIPTION_PAGE_SIZE + 1,
				);
				const history = list.slice(0, SUBSCRIPTION_PAGE_SIZE);
				const [latest] =
					offset === 0 ? history : await subscriptionHistory(tx, organization.id, 0, 1);
				const audit = await tx.$queryRaw<SubscriptionAuditDto[]>`
				SELECT e.id, e.assignment_id AS "assignmentId", e.actor_platform_staff_id AS "actorPlatformStaffId",
					e.action, e.created_at AS "createdAt"
				FROM public.platform_subscription_audit_events e
				JOIN public.organization_subscription_assignments a ON a.id = e.assignment_id
				WHERE a.organization_id = ${organization.id}::uuid
					AND a.id = ANY(${history.map(({ id }) => id)}::uuid[])
				ORDER BY e.created_at DESC, e.id
			`;
				return {
					current,
					scheduled: latest && latest.effectiveAt > organization.now ? latest : null,
					latestAssignmentId: latest?.id ?? null,
					history,
					audit,
					hasMore: list.length > SUBSCRIPTION_PAGE_SIZE,
				};
			},
			{ ...transactionOptions, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
		);
	}

	async assign(
		organizationId: string,
		input: AssignSubscriptionDto,
		actor: AuditActor,
	): Promise<{ id: string }> {
		return this.prisma.$transaction(async (tx) => {
			const plan = await this.prepareAssignment(tx, organizationId, input);
			const impact = await subscriptionImpact(tx, organizationId, input, plan);
			if (impact.confirmationToken !== null && input.confirmationToken !== impact.confirmationToken)
				throw new ApiProblemException('SUBSCRIPTION_DOWNGRADE_REVIEW_REQUIRED');
			const { effectiveAt, expiresAt } = plan;

			const id = randomUUID();
			const created = await tx.$executeRaw`
				INSERT INTO public.organization_subscription_assignments
					(id, organization_id, plan_version_id, effective_at, expires_at)
				SELECT ${id}::uuid, ${organizationId}::uuid, v.id, ${effectiveAt}, ${expiresAt}::timestamptz
				FROM public.platform_subscription_plan_versions v
				WHERE v.id = ${input.planVersionId}::uuid AND v.published_at IS NOT NULL
			`;
			if (created !== 1) throw new ApiProblemException('RESOURCE_CONFLICT');
			await writeAudit(tx, actor, 'subscription_assigned', id);
			return { id };
		}, transactionOptions);
	}

	previewAssignment(
		organizationId: string,
		input: AssignSubscriptionDto,
	): Promise<SubscriptionImpactDto> {
		return this.prisma.$transaction(async (tx) => {
			const plan = await this.prepareAssignment(tx, organizationId, input);
			return subscriptionImpact(tx, organizationId, input, plan);
		}, transactionOptions);
	}

	private async prepareAssignment(
		tx: Prisma.TransactionClient,
		organizationId: string,
		input: AssignSubscriptionDto,
	) {
		const [organization] = await tx.$queryRaw<{ status: string }[]>`
			SELECT status::text FROM public.organizations WHERE id = ${organizationId}::uuid FOR UPDATE
		`;
		if (!organization) throw new ApiProblemException('RESOURCE_NOT_FOUND');
		if (organization.status !== 'pending' && organization.status !== 'active')
			throw new ApiProblemException('RESOURCE_CONFLICT');

		const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
		if (!clock) throw new ApiProblemException('SERVICE_UNAVAILABLE');
		const now = clock.now;
		const effectiveAt = input.effectiveAt ? new Date(input.effectiveAt) : now;
		const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
		if (effectiveAt < now || (expiresAt && expiresAt <= effectiveAt))
			throw new ApiProblemException('VALIDATION_FAILED');

		const [previous] = await tx.$queryRaw<{ id: string; effectiveAt: Date }[]>`
			SELECT id, effective_at AS "effectiveAt" FROM public.organization_subscription_assignments
			WHERE organization_id = ${organizationId}::uuid ORDER BY effective_at DESC LIMIT 1
		`;
		if (
			(previous?.id ?? null) !== input.expectedAssignmentId ||
			(previous && previous.effectiveAt >= now)
		)
			throw new ApiProblemException('RESOURCE_CONFLICT');

		const [target] = await tx.$queryRaw<{ hasRoles: boolean }[]>`
			SELECT EXISTS (
				SELECT 1 FROM public.platform_subscription_plan_features
				WHERE plan_version_id = v.id AND feature_key = ${ROLES_MANAGEMENT_FEATURE}
			) AS "hasRoles"
			FROM public.platform_subscription_plan_versions v
			WHERE v.id = ${input.planVersionId}::uuid AND v.published_at IS NOT NULL
		`;
		if (!target) throw new ApiProblemException('RESOURCE_CONFLICT');
		return { effectiveAt, expiresAt, hasRoles: target.hasRoles };
	}

	private async insertDraft(
		tx: Prisma.TransactionClient,
		planId: string,
		version: number,
		input: SubscriptionDraftDto,
		actor: AuditActor,
	): Promise<SubscriptionVersionDto> {
		const id = randomUUID();
		await tx.$executeRaw`
			INSERT INTO public.platform_subscription_plan_versions (id, plan_id, version, name, description)
			VALUES (${id}::uuid, ${planId}::uuid, ${version}, ${validName(input)}, ${input.description.trim()})
		`;
		await this.replaceFeatures(tx, id, input.featureKeys);
		await writeAudit(tx, actor, 'draft_created', id);
		return readVersion(tx, id);
	}

	private async replaceFeatures(
		tx: Prisma.TransactionClient,
		id: string,
		keys: string[],
	): Promise<void> {
		await tx.$executeRaw`
			DELETE FROM public.platform_subscription_plan_features WHERE plan_version_id = ${id}::uuid
		`;
		const inserted = await tx.$executeRaw`
			INSERT INTO public.platform_subscription_plan_features (plan_version_id, feature_key)
			SELECT ${id}::uuid, key FROM public.platform_subscription_features WHERE key = ANY(${keys}::text[])
		`;
		if (inserted !== keys.length) throw new ApiProblemException('VALIDATION_FAILED');
	}
}

function validName(input: SubscriptionDraftDto): string {
	const name = input.name.trim();
	if (!name) throw new ApiProblemException('VALIDATION_FAILED');
	return name;
}

async function readVersion(
	tx: Prisma.TransactionClient,
	id: string,
): Promise<SubscriptionVersionDto> {
	const [version] = await tx.$queryRaw<
		SubscriptionVersionDto[]
	>`${versions} WHERE v.id = ${id}::uuid`;
	if (!version) throw new ApiProblemException('RESOURCE_NOT_FOUND');
	return version;
}

async function writeAudit(
	tx: Prisma.TransactionClient,
	actor: AuditActor,
	action: 'draft_created' | 'draft_updated' | 'version_published' | 'subscription_assigned',
	id: string,
): Promise<void> {
	const assignment = action === 'subscription_assigned';
	await tx.$executeRaw`
		INSERT INTO public.platform_subscription_audit_events
			(id, actor_platform_staff_id, request_id, action, plan_version_id, assignment_id)
		VALUES (${randomUUID()}::uuid, ${actor.platformStaffId}::uuid, ${actor.requestId}, ${action},
			${assignment ? null : id}::uuid, ${assignment ? id : null}::uuid)
	`;
}
