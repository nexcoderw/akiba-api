import { Injectable } from '@nestjs/common';
import { Prisma, TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import { databaseSqlState } from '../../../common/errors/database-error-code.js';
import {
	ADVANCED_REPORTS_FEATURE,
	organizationFeatureKeys,
	ROLES_MANAGEMENT_FEATURE,
} from '../../subscriptions/subscription-entitlements.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION as permission } from '../tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import type {
	StockReconciliation,
	StockReconciliationQuery,
	StockReport,
	StockReportQuery,
} from './organization-stock-report.dto.js';

const day = 86_400_000;
const pageSize = 25;
const budget = {
	maxWait: 5_000,
	timeout: 10_000,
	isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
};

interface ReportScope {
	organizationId: string;
	productId: string;
	branchId: string;
}

interface ReportWindow {
	start: Date;
	end: Date;
}

interface ScopeRow {
	branchId: string;
	productName: string;
	branchName: string;
	unit: string;
	checkedAt: Date;
}

type ReportTotals = Omit<
	StockReport,
	'from' | 'to' | 'productName' | 'branchName' | 'unit' | 'checkedAt'
>;
type ReconciliationTotals = Omit<
	StockReconciliation,
	'productName' | 'branchName' | 'unit' | 'checkedAt' | 'next'
>;

// Separate directions let PostgreSQL use an organization/product/branch index for each scan.
function branchMovements(scope: ReportScope, window?: ReportWindow): Prisma.Sql {
	const { organizationId, productId, branchId } = scope;
	const dates = window
		? Prisma.sql`AND occurred_at >= ${window.start} AND occurred_at < ${window.end}`
		: Prisma.empty;
	return Prisma.sql`
		SELECT id, kind, quantity, false AS incoming FROM public.organization_stock_movements
		WHERE organization_id = ${organizationId}::uuid AND product_id = ${productId}::uuid
			AND source_branch_id = ${branchId}::uuid ${dates}
		UNION ALL
		SELECT id, kind, quantity, true AS incoming FROM public.organization_stock_movements
		WHERE organization_id = ${organizationId}::uuid AND product_id = ${productId}::uuid
			AND destination_branch_id = ${branchId}::uuid ${dates}
	`;
}

@Injectable()
export class OrganizationStockReportService {
	constructor(
		private readonly transactions: TenantTransactionService,
		private readonly authorization: OrganizationAuthorizationService,
	) {}

	async report(
		context: TenantSecurityContext,
		productId: string,
		query: StockReportQuery,
	): Promise<StockReport> {
		const start = Date.parse(`${query.from}T00:00:00+02:00`);
		const end = Date.parse(`${query.to}T00:00:00+02:00`) + day;
		if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 90 * day)
			throw new ApiProblemException('VALIDATION_FAILED');

		return this.run(context.organizationId, async (tx) => {
			const now = new Date();
			const keys = await organizationFeatureKeys(tx, context.organizationId, now);
			const grants = await this.authorization.effectiveInTransaction(
				tx,
				context,
				keys.includes(ROLES_MANAGEMENT_FEATURE),
			);
			if (!grants.has(permission.stockRead) || !grants.has(permission.reportsRead))
				throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
			if (!keys.includes(ADVANCED_REPORTS_FEATURE))
				throw new ApiProblemException('ORGANIZATION_FEATURE_NOT_ENTITLED');

			const { branchId, ...scope } = await this.readScope(
				tx,
				context.organizationId,
				productId,
				query.branch,
			);
			const moves = branchMovements(
				{ organizationId: context.organizationId, productId, branchId },
				{ start: new Date(start), end: new Date(end) },
			);
			await tx.$executeRaw`SET LOCAL statement_timeout = '6s'`;
			const [totals] = await tx.$queryRaw<ReportTotals[]>`
				SELECT COUNT(*)::text AS "movementCount",
					COALESCE(SUM(quantity) FILTER (WHERE kind = 'receipt' AND incoming), 0)::text AS received,
					COALESCE(SUM(quantity) FILTER (WHERE kind = 'issue' AND NOT incoming), 0)::text AS issued,
					COALESCE(SUM(quantity) FILTER (WHERE kind = 'transfer' AND incoming), 0)::text AS "transferredIn",
					COALESCE(SUM(quantity) FILTER (WHERE kind = 'transfer' AND NOT incoming), 0)::text AS "transferredOut",
					COALESCE(SUM(quantity) FILTER (WHERE kind = 'waste' AND NOT incoming), 0)::text AS wasted,
					COALESCE(SUM(CASE WHEN incoming THEN quantity ELSE -quantity END), 0)::text AS "netChange"
				FROM (${moves}) movement
			`;
			if (!totals) throw new ApiProblemException('SERVICE_UNAVAILABLE');
			return { ...scope, from: query.from, to: query.to, ...totals };
		});
	}

	reconcile(
		context: TenantSecurityContext,
		productId: string,
		query: StockReconciliationQuery,
	): Promise<StockReconciliation> {
		const { organizationId } = context;
		return this.run(organizationId, async (tx) => {
			const grants = await this.authorization.effectiveInTransaction(tx, context);
			if (!grants.has(permission.stockRead))
				throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');

			const { branchId, ...scope } = await this.readScope(
				tx,
				organizationId,
				productId,
				query.branch,
			);
			const moves = branchMovements({ organizationId, productId, branchId });
			await tx.$executeRaw`SET LOCAL statement_timeout = '6s'`;
			const [result] = await tx.$queryRaw<ReconciliationTotals[]>`
				WITH moves AS MATERIALIZED (${moves}),
				expected_lots AS MATERIALIZED (
					SELECT allocation.expires_on,
						SUM(CASE WHEN moves.incoming THEN allocation.quantity ELSE -allocation.quantity END) AS quantity
					FROM moves
					JOIN public.organization_stock_expiry_allocations allocation
						ON allocation.organization_id = ${organizationId}::uuid AND allocation.movement_id = moves.id
					GROUP BY allocation.expires_on
				),
				recorded_lots AS MATERIALIZED (
					SELECT expires_on, quantity FROM public.organization_stock_expiry_balances
					WHERE organization_id = ${organizationId}::uuid AND product_id = ${productId}::uuid
						AND branch_id = ${branchId}::uuid AND quantity <> 0
				),
				differences AS MATERIALIZED (
					SELECT expires_on, COALESCE(expected.quantity, 0) AS expected, COALESCE(recorded.quantity, 0) AS recorded
					FROM expected_lots expected FULL JOIN recorded_lots recorded USING (expires_on)
					WHERE COALESCE(expected.quantity, 0) <> COALESCE(recorded.quantity, 0)
				),
				totals AS (
					SELECT
						COALESCE((SELECT SUM(CASE WHEN incoming THEN quantity ELSE -quantity END) FROM moves), 0) AS expected,
						COALESCE((SELECT quantity FROM public.organization_stock_balances
							WHERE organization_id = ${organizationId}::uuid AND product_id = ${productId}::uuid
								AND branch_id = ${branchId}::uuid), 0) AS recorded,
						COALESCE((SELECT SUM(quantity) FROM expected_lots), 0) AS expected_dated,
						COALESCE((SELECT SUM(quantity) FROM recorded_lots), 0) AS recorded_dated,
						(SELECT COUNT(*) FROM differences) AS mismatch_count
				),
				status AS (
					SELECT expected, recorded, expected_dated, recorded_dated, mismatch_count,
						(expected < expected_dated OR recorded < recorded_dated
						OR EXISTS (SELECT 1 FROM expected_lots WHERE quantity < 0)) AS invalid_dated
					FROM totals
				)
				SELECT (expected = recorded AND mismatch_count = 0 AND NOT invalid_dated) AS consistent,
					invalid_dated AS "invalidDatedBalance", expected::text AS expected, recorded::text AS recorded,
					expected_dated::text AS "expectedDated", recorded_dated::text AS "recordedDated",
					mismatch_count::text AS "lotMismatchCount",
					COALESCE((
						SELECT jsonb_agg(to_jsonb(page) ORDER BY page."expiresOn")
						FROM (
							SELECT to_char(expires_on, 'YYYY-MM-DD') AS "expiresOn",
								expected::text AS expected, recorded::text AS recorded
							FROM differences
							${query.after ? Prisma.sql`WHERE expires_on > ${query.after}::date` : Prisma.empty}
							ORDER BY expires_on LIMIT ${pageSize + 1}
						) page
					), '[]'::jsonb) AS "lotDifferences"
				FROM status
			`;
			if (!result) throw new ApiProblemException('SERVICE_UNAVAILABLE');
			const page = result.lotDifferences.slice(0, pageSize);
			return {
				...scope,
				...result,
				lotDifferences: page,
				next: result.lotDifferences.length > pageSize ? (page.at(-1)?.expiresOn ?? null) : null,
			};
		});
	}

	private async run<T>(
		organizationId: string,
		work: (tx: Prisma.TransactionClient) => Promise<T>,
	): Promise<T> {
		try {
			return await this.transactions.run({ organizationId }, work, budget);
		} catch (error: unknown) {
			if (databaseSqlState(error) === '57014') {
				throw new ApiProblemException('SERVICE_UNAVAILABLE', [], error);
			}
			throw error;
		}
	}

	private async readScope(
		tx: Prisma.TransactionClient,
		organizationId: string,
		productId: string,
		branchCode: string,
	): Promise<ScopeRow> {
		const [scope] = await tx.$queryRaw<ScopeRow[]>`
			SELECT product.name AS "productName", branch.name AS "branchName", product.unit,
				branch.id AS "branchId", transaction_timestamp() AS "checkedAt"
			FROM public.organization_catalog_items product
			JOIN public.organization_branches branch ON branch.organization_id = product.organization_id
			WHERE product.organization_id = ${organizationId}::uuid AND product.id = ${productId}::uuid
				AND product.kind = 'product' AND branch.code = ${branchCode}
		`;
		if (!scope) throw new ApiProblemException('RESOURCE_NOT_FOUND');
		return scope;
	}
}
