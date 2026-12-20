import { Injectable } from '@nestjs/common';
import { Prisma } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import type { StockKind } from './organization-inventory.dto.js';

const today = Prisma.sql`(CURRENT_TIMESTAMP AT TIME ZONE 'Africa/Kigali')::date`;

// Both inventory readers use the same definition of usable and low stock.
export const expirySummary: Prisma.Sql = Prisma.sql`
	LEFT JOIN LATERAL (
		SELECT
			COALESCE(SUM(lot.quantity) FILTER (WHERE lot.expires_on < ${today}), 0::numeric(18,3)) AS expired,
			COALESCE(SUM(lot.quantity) FILTER (
				WHERE lot.expires_on BETWEEN ${today} AND ${today} + 30
			), 0::numeric(18,3)) AS expiring
		FROM public.organization_stock_expiry_balances lot
		WHERE lot.organization_id = balance.organization_id AND lot.product_id = balance.product_id
			AND lot.branch_id = balance.branch_id AND lot.quantity > 0
	) expiry ON true
`;

export const expiryFields: Prisma.Sql = Prisma.sql`
	COALESCE(balance.quantity, 0::numeric(18,3))::text AS quantity,
	(COALESCE(balance.quantity, 0::numeric(18,3)) - expiry.expired)::text AS usable,
	expiry.expired::text AS expired, expiry.expiring::text AS expiring,
	balance.low_stock_threshold::text AS threshold,
	COALESCE(balance.quantity - expiry.expired <= balance.low_stock_threshold, false) AS "lowStock"
`;

interface Allocation {
	organizationId: string;
	productId: string;
	movementId: string;
	source: string | null;
	destination: string | null;
	sourceBefore: string | null;
	expiresOn: string | null;
	kind: StockKind;
	quantity: Prisma.Decimal;
	occurredAt?: Date;
}

@Injectable()
export class OrganizationStockExpiryService {
	/** Called under the inventory product lock, in the same transaction as the ledger and balances. */
	async apply(tx: Prisma.TransactionClient, movement: Allocation): Promise<void> {
		const {
			organizationId,
			productId,
			movementId,
			source,
			destination,
			sourceBefore,
			expiresOn,
			kind,
			quantity,
			occurredAt,
		} = movement;
		if (!source && !expiresOn) return;
		const amount = quantity.toFixed(3);
		const movementDay = occurredAt
			? Prisma.sql`(${occurredAt}::timestamptz AT TIME ZONE 'Africa/Kigali')::date`
			: today;

		if (source) {
			if (sourceBefore === null) throw new ApiProblemException('STOCK_EXPIRY_CONFLICT');
			const [totals] = await tx.$queryRaw<{ dated: string; expired: string; selected: string }[]>`
				SELECT COALESCE(SUM(quantity), 0)::text AS dated,
				COALESCE(SUM(quantity) FILTER (WHERE expires_on < ${movementDay}), 0)::text AS expired,
					COALESCE(SUM(quantity) FILTER (WHERE expires_on = ${expiresOn}::date), 0)::text AS selected
				FROM public.organization_stock_expiry_balances
				WHERE organization_id = ${organizationId}::uuid AND product_id = ${productId}::uuid
					AND branch_id = ${source}::uuid AND quantity > 0
			`;
			if (!totals) throw new ApiProblemException('STOCK_EXPIRY_CONFLICT');
			const onHand = new Prisma.Decimal(sourceBefore);
			const dated = new Prisma.Decimal(totals.dated);
			const expired = new Prisma.Decimal(totals.expired);
			const undated = onHand.minus(dated);
			const available =
				kind === 'waste'
					? expiresOn
						? new Prisma.Decimal(totals.selected)
						: undated
					: onHand.minus(expired);
			if (undated.lt(0) || available.lt(quantity))
				throw new ApiProblemException('STOCK_EXPIRY_CONFLICT');
			if (!expiresOn && (kind === 'waste' || dated.eq(expired))) return;
		}

		if (expiresOn) {
			const recorded = await tx.$executeRaw`
				INSERT INTO public.organization_stock_expiry_allocations
					(organization_id, movement_id, expires_on, quantity)
				SELECT ${organizationId}::uuid, ${movementId}::uuid, ${expiresOn}::date, ${amount}::numeric
				WHERE ${kind} <> 'receipt' OR ${expiresOn}::date >= ${movementDay}
			`;
			if (recorded !== 1) throw new ApiProblemException('STOCK_EXPIRY_CONFLICT');
		} else if (source && kind !== 'waste') {
			await tx.$executeRaw`
				WITH ordered_lots AS (
					SELECT expires_on, quantity, COALESCE(SUM(quantity) OVER (
						ORDER BY expires_on ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
					), 0) AS earlier
					FROM public.organization_stock_expiry_balances
					WHERE organization_id = ${organizationId}::uuid AND product_id = ${productId}::uuid
						AND branch_id = ${source}::uuid AND quantity > 0 AND expires_on >= ${movementDay}
				)
				INSERT INTO public.organization_stock_expiry_allocations
					(organization_id, movement_id, expires_on, quantity)
				SELECT ${organizationId}::uuid, ${movementId}::uuid, expires_on, LEAST(quantity, ${amount}::numeric - earlier)
				FROM ordered_lots WHERE earlier < ${amount}::numeric
			`;
		}

		if (source) {
			await tx.$executeRaw`
				UPDATE public.organization_stock_expiry_balances lot
				SET quantity = lot.quantity - allocation.quantity
				FROM public.organization_stock_expiry_allocations allocation
				WHERE allocation.organization_id = ${organizationId}::uuid AND allocation.movement_id = ${movementId}::uuid
					AND lot.organization_id = allocation.organization_id AND lot.expires_on = allocation.expires_on
					AND lot.product_id = ${productId}::uuid AND lot.branch_id = ${source}::uuid
			`;
		}
		if (destination) {
			await tx.$executeRaw`
				INSERT INTO public.organization_stock_expiry_balances AS lot
					(organization_id, product_id, branch_id, expires_on, quantity)
				SELECT organization_id, ${productId}::uuid, ${destination}::uuid, expires_on, quantity
				FROM public.organization_stock_expiry_allocations
				WHERE organization_id = ${organizationId}::uuid AND movement_id = ${movementId}::uuid
				ON CONFLICT (organization_id, product_id, branch_id, expires_on)
				DO UPDATE SET quantity = lot.quantity + EXCLUDED.quantity
			`;
		}
	}
}
