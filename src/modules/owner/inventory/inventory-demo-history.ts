import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';

export const INVENTORY_DEMO_SLUG = 'akiba-inventory-demo';

/** Only the local CLI displays the hint. HTTP errors retain the public problem catalog. */
export class InventoryDemoAccessError extends ApiProblemException {
	constructor(readonly operatorHint: string) {
		super('ORGANIZATION_ACCESS_DENIED');
	}
}

export interface InventoryDemoHistory {
	readonly occurredAt: Date;
	readonly batch: string;
}

export function assertInventoryDemoContext(context: TenantSecurityContext): void {
	if (process.env.NODE_ENV !== 'development' || context.organizationSlug !== INVENTORY_DEMO_SLUG) {
		throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
	}
}
