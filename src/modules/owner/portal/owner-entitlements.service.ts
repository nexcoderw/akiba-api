import { Injectable } from '@nestjs/common';
import { TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import type { SubscriptionEntitlementsDto } from './dto/subscription-entitlements.dto.js';
import { organizationFeatureKeys } from '../../subscriptions/subscription-entitlements.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION } from '../tenant/organization-permission.constants.js';
import { TenantAuthorizationService } from '../tenant/tenant-authorization.service.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';

@Injectable()
export class OwnerEntitlementsService {
	constructor(
		private readonly tenants: TenantAuthorizationService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly transactions: TenantTransactionService,
	) {}

	read(context: TenantSecurityContext): Promise<SubscriptionEntitlementsDto> {
		this.tenants.assert(context);
		return this.transactions.run(
			{ organizationId: context.organizationId },
			async (transaction) => {
				const permissions = await this.authorization.effectiveInTransaction(transaction, context);
				if (!permissions.has(ORGANIZATION_PERMISSION.dashboardRead))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				return {
					featureKeys: await organizationFeatureKeys(
						transaction,
						context.organizationId,
						new Date(),
					),
				};
			},
		);
	}
}
