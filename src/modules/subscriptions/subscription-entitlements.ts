import { Prisma } from '@nexcoderw/akiba-db';

export const ROLES_MANAGEMENT_FEATURE = 'organization.roles_management';
export const ADVANCED_REPORTS_FEATURE = 'organization.advanced_reports';

export interface SubscriptionAssignment {
	id: string;
	planVersionId: string;
	name: string;
	version: number;
	effectiveAt: Date;
	expiresAt: Date | null;
	featureKeys: string[];
}

interface SubscriptionReader {
	$queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<T>;
}

const assignmentColumns = Prisma.sql`
	a.id, a.plan_version_id AS "planVersionId", v.name, v.version,
	a.effective_at AS "effectiveAt", a.expires_at AS "expiresAt",
	ARRAY(SELECT f.feature_key FROM public.platform_subscription_plan_features f
		WHERE f.plan_version_id = v.id ORDER BY f.feature_key) AS "featureKeys"
`;

export async function activeSubscription(
	transaction: SubscriptionReader,
	organizationId: string,
	now: Date,
	requireActive = false,
): Promise<SubscriptionAssignment | null> {
	const [assignment] = await transaction.$queryRaw<SubscriptionAssignment[]>`
		SELECT ${assignmentColumns}
		FROM (
			SELECT id, plan_version_id, effective_at, expires_at
			FROM public.organization_subscription_assignments
			WHERE organization_id = ${organizationId}::uuid AND effective_at <= ${now}
			ORDER BY effective_at DESC LIMIT 1
		) a
		JOIN public.platform_subscription_plan_versions v ON v.id = a.plan_version_id
		WHERE v.published_at IS NOT NULL AND (NOT ${requireActive} OR EXISTS (
			SELECT 1 FROM public.organizations WHERE id = ${organizationId}::uuid AND status = 'active'
		))
	`;
	return assignment && (assignment.expiresAt === null || assignment.expiresAt > now)
		? assignment
		: null;
}

export async function subscriptionHistory(
	transaction: SubscriptionReader,
	organizationId: string,
	offset: number,
	limit: number,
): Promise<SubscriptionAssignment[]> {
	return transaction.$queryRaw<SubscriptionAssignment[]>`
		SELECT ${assignmentColumns}
		FROM public.organization_subscription_assignments a
		JOIN public.platform_subscription_plan_versions v ON v.id = a.plan_version_id
		WHERE a.organization_id = ${organizationId}::uuid
		ORDER BY a.effective_at DESC LIMIT ${limit} OFFSET ${offset}
	`;
}

/** Call with a trusted tenant ID inside the authorized tenant transaction. */
export async function organizationFeatureKeys(
	transaction: SubscriptionReader,
	organizationId: string,
	now: Date,
): Promise<string[]> {
	return (await activeSubscription(transaction, organizationId, now, true))?.featureKeys ?? [];
}
