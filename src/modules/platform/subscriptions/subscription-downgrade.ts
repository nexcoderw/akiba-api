import { createHash } from 'node:crypto';

import type { Prisma } from '@nexcoderw/akiba-db';

import {
	ORGANIZATION_OWNER_ROLE_KEY,
	ORGANIZATION_PERMISSION,
	OWNER_ONLY_ORGANIZATION_PERMISSIONS,
} from '../../owner/tenant/organization-permission.constants.js';
import {
	activeSubscription,
	ROLES_MANAGEMENT_FEATURE,
} from '../../subscriptions/subscription-entitlements.js';
import type { AssignSubscriptionDto, SubscriptionImpactDto } from './subscription-contracts.js';

interface AssignmentPlan {
	effectiveAt: Date;
	expiresAt: Date | null;
	hasRoles: boolean;
}

interface ImpactRow {
	memberCount: number;
	capabilities: string[];
	teammates: { name: string; capabilityKeys: string[] }[];
	fingerprint: string;
}

const noImpact: SubscriptionImpactDto = {
	endsAtExpiry: false,
	memberCount: 0,
	capabilities: [],
	teammates: [],
	confirmationToken: null,
};

/** Caller holds the organization lock for assignments and role authorization mutations. */
export async function subscriptionImpact(
	tx: Prisma.TransactionClient,
	organizationId: string,
	input: AssignSubscriptionDto,
	plan: AssignmentPlan,
): Promise<SubscriptionImpactDto> {
	if (plan.hasRoles && plan.expiresAt === null) return noImpact;
	const current = await activeSubscription(tx, organizationId, plan.effectiveAt);
	const endsAtExpiry = plan.hasRoles && plan.expiresAt !== null;
	const loss =
		endsAtExpiry ||
		(!plan.hasRoles && current?.featureKeys.includes(ROLES_MANAGEMENT_FEATURE) === true);
	if (!loss) return noImpact;

	const grantKeys = Object.values(ORGANIZATION_PERMISSION).filter(
		(key) => !OWNER_ONLY_ORGANIZATION_PERMISSIONS.has(key),
	);
	const [impact] = await tx.$queryRaw<ImpactRow[]>`
		WITH affected_grants AS (
			SELECT DISTINCT m.id, u.display_name AS name, p.key
			FROM public.organization_memberships m
			JOIN public.users u ON u.id = m.user_id
			JOIN public.organization_membership_roles mr
				ON mr.organization_id = m.organization_id AND mr.organization_membership_id = m.id
			JOIN public.organization_roles r
				ON r.organization_id = mr.organization_id AND r.id = mr.organization_role_id
			JOIN public.organization_role_permissions rp
				ON rp.organization_id = r.organization_id AND rp.organization_role_id = r.id
			JOIN public.organization_permissions p ON p.id = rp.organization_permission_id
			WHERE m.organization_id = ${organizationId}::uuid AND m.status = 'active'
				AND u.status = 'active' AND u.email_verified_at IS NOT NULL
				AND r.is_active AND NOT r.is_system AND p.key = ANY(${grantKeys}::text[])
				AND NOT EXISTS (
					SELECT 1 FROM public.organization_membership_roles owners
					JOIN public.organization_roles owner_role ON owner_role.organization_id = owners.organization_id
						AND owner_role.id = owners.organization_role_id
					WHERE owners.organization_id = m.organization_id AND owners.organization_membership_id = m.id
						AND owner_role.is_active AND owner_role.is_system
						AND owner_role.key = ${ORGANIZATION_OWNER_ROLE_KEY}
				)
		), teammates AS (
			SELECT id, name, array_agg(key ORDER BY key) AS "capabilityKeys"
			FROM affected_grants GROUP BY id, name
		)
		SELECT (SELECT count(*)::int FROM teammates) AS "memberCount",
			ARRAY(SELECT DISTINCT key FROM affected_grants ORDER BY key) AS capabilities,
			COALESCE((SELECT json_agg(json_build_object('name', name, 'capabilityKeys', "capabilityKeys") ORDER BY name, id)
				FROM (SELECT id, name, "capabilityKeys" FROM teammates ORDER BY name, id LIMIT 50) sample), '[]'::json) AS teammates,
			md5(COALESCE((SELECT string_agg(json_build_array(id, name, "capabilityKeys")::text,
				',' ORDER BY id) FROM teammates), '')) AS fingerprint
	`;
	if (!impact) throw new Error('Missing subscription impact result.');
	const confirmationToken = createHash('sha256')
		.update(
			JSON.stringify([
				organizationId,
				input.planVersionId,
				input.expectedAssignmentId,
				input.effectiveAt ?? null,
				input.expiresAt ?? null,
				endsAtExpiry,
				current?.id ?? null,
				impact.fingerprint,
			]),
		)
		.digest('hex');
	return {
		endsAtExpiry,
		memberCount: impact.memberCount,
		capabilities: impact.capabilities,
		teammates: impact.teammates,
		confirmationToken,
	};
}
