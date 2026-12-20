import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { Prisma, TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import {
	OrganizationBusinessAuditService,
	type BusinessChanges,
} from '../catalog/organization-business-audit.service.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION as permission } from '../tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import { assertInventoryDemoContext, type InventoryDemoHistory } from './inventory-demo-history.js';
import type {
	PostStockMovement,
	StockAlertPage,
	StockAlertQuery,
	StockDetail,
	StockProductPage,
	StockProductQuery,
	StockQuery,
	StockThresholdInput,
} from './organization-inventory.dto.js';
import {
	expiryFields,
	expirySummary,
	OrganizationStockExpiryService,
} from './organization-stock-expiry.service.js';

const pageSize = 25;
const budget = { maxWait: 5_000, timeout: 10_000 };
const snapshot = { ...budget, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
const maxQuantity = new Prisma.Decimal('999999999999999.999');
const auditAction = {
	receipt: 'stock_received',
	issue: 'stock_issued',
	transfer: 'stock_transferred',
	waste: 'stock_wasted',
} as const;

@Injectable()
export class OrganizationInventoryService {
	constructor(
		private readonly transactions: TenantTransactionService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly audit: OrganizationBusinessAuditService,
		private readonly expiry: OrganizationStockExpiryService,
	) {}

	list(context: TenantSecurityContext, query: StockProductQuery): Promise<StockProductPage> {
		const { organizationId } = context;
		return this.transactions.run(
			{ organizationId },
			async (tx) => {
				const grants = await this.authorization.effectiveInTransaction(tx, context);
				if (!grants.has(permission.stockRead))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				const term = query.q?.trim().replace(/[\\%_]/gu, '\\$&');
				const rows = await tx.$queryRaw<StockProductPage['items']>`
				SELECT id, name, sku, unit FROM public.organization_catalog_items
				WHERE organization_id = ${organizationId}::uuid AND kind = 'product' AND archived_at IS NULL
				${query.after ? Prisma.sql`AND id > ${query.after}::uuid` : Prisma.empty}
				${term ? Prisma.sql`AND (lower(name) LIKE lower(${`${term}%`}) OR sku LIKE ${`${term.toUpperCase()}%`})` : Prisma.empty}
				ORDER BY id LIMIT ${pageSize + 1}
			`;
				const items = rows.slice(0, pageSize);
				return { items, next: rows.length > pageSize ? (items.at(-1)?.id ?? null) : null };
			},
			budget,
		);
	}

	read(context: TenantSecurityContext, productId: string, query: StockQuery): Promise<StockDetail> {
		const { organizationId } = context;
		return this.transactions.run(
			{ organizationId },
			async (tx) => {
				const grants = await this.authorization.effectiveInTransaction(tx, context);
				if (!grants.has(permission.stockRead))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				const product = await tx.organizationCatalogItem.findFirst({
					where: { organizationId, id: productId, kind: 'product' },
					select: { name: true, unit: true, archivedAt: true },
				});
				if (!product) throw new ApiProblemException('RESOURCE_NOT_FOUND');
				const branches = await tx.$queryRaw<StockDetail['branches']>`
				SELECT branch.code, branch.name, (branch.archived_at IS NULL) AS active,
					${expiryFields}
				FROM public.organization_branches branch
				LEFT JOIN public.organization_stock_balances balance
					ON balance.organization_id = branch.organization_id AND balance.branch_id = branch.id
					AND balance.product_id = ${productId}::uuid
				${expirySummary}
				WHERE branch.organization_id = ${organizationId}::uuid
					AND (branch.archived_at IS NULL OR balance.branch_id IS NOT NULL)
					${query.branchAfter ? Prisma.sql`AND branch.code > ${query.branchAfter}` : Prisma.empty}
				ORDER BY branch.code LIMIT ${pageSize + 1}
			`;
				const movements = await tx.$queryRaw<StockDetail['movements']>`
				SELECT movement.id, movement.kind, source.code AS source, destination.code AS destination,
					movement.quantity::text AS quantity, movement.reason, movement.occurred_at AS "occurredAt",
					audit.actor_name AS "actorName", allocations."earliestExpiry", allocations."datedQuantity"
				FROM public.organization_stock_movements movement
				JOIN public.organization_business_audit_events audit
					ON audit.organization_id = movement.organization_id AND audit.resource_id = movement.id
					AND audit.action IN ('stock_received', 'stock_issued', 'stock_transferred', 'stock_wasted')
				LEFT JOIN LATERAL (
					SELECT to_char(MIN(expires_on), 'YYYY-MM-DD') AS "earliestExpiry",
						COALESCE(SUM(quantity), 0::numeric(18,3))::text AS "datedQuantity"
					FROM public.organization_stock_expiry_allocations
					WHERE organization_id = movement.organization_id AND movement_id = movement.id
				) allocations ON true
				LEFT JOIN public.organization_branches source
					ON source.organization_id = movement.organization_id AND source.id = movement.source_branch_id
				LEFT JOIN public.organization_branches destination
					ON destination.organization_id = movement.organization_id AND destination.id = movement.destination_branch_id
				WHERE movement.organization_id = ${organizationId}::uuid AND movement.product_id = ${productId}::uuid
				${
					query.after
						? Prisma.sql`AND (movement.occurred_at, movement.id) < (
					SELECT occurred_at, id FROM public.organization_stock_movements
					WHERE organization_id = ${organizationId}::uuid AND id = ${query.after}::uuid
						AND product_id = ${productId}::uuid
				)`
						: Prisma.empty
				}
				ORDER BY movement.occurred_at DESC, movement.id DESC LIMIT ${pageSize + 1}
			`;
				const branchPage = branches.slice(0, pageSize);
				const movementPage = movements.slice(0, pageSize);
				const lots = query.lotBranch
					? await tx.$queryRaw<StockDetail['expiryLots']>`
					SELECT to_char(lot.expires_on, 'YYYY-MM-DD') AS "expiresOn", lot.quantity::text AS quantity
					FROM public.organization_stock_expiry_balances lot
					JOIN public.organization_branches branch
						ON branch.organization_id = lot.organization_id AND branch.id = lot.branch_id
					WHERE lot.organization_id = ${organizationId}::uuid AND lot.product_id = ${productId}::uuid
						AND branch.code = ${query.lotBranch} AND lot.quantity > 0
						${query.lotAfter ? Prisma.sql`AND lot.expires_on > ${query.lotAfter}::date` : Prisma.empty}
					ORDER BY lot.expires_on LIMIT ${pageSize + 1}
				`
					: [];
				const expiryLots = lots.slice(0, pageSize);
				return {
					name: product.name,
					unit: product.unit,
					canPost: !product.archivedAt && grants.has(permission.stockManage),
					branches: branchPage,
					nextBranch: branches.length > pageSize ? (branchPage.at(-1)?.code ?? null) : null,
					movements: movementPage,
					nextMovement: movements.length > pageSize ? (movementPage.at(-1)?.id ?? null) : null,
					expiryLots,
					nextLot: lots.length > pageSize ? (expiryLots.at(-1)?.expiresOn ?? null) : null,
				};
			},
			snapshot,
		);
	}

	alerts(context: TenantSecurityContext, query: StockAlertQuery): Promise<StockAlertPage> {
		const { organizationId } = context;
		if (Boolean(query.afterProduct) !== Boolean(query.afterBranch))
			throw new ApiProblemException('VALIDATION_FAILED');
		return this.transactions.run(
			{ organizationId },
			async (tx) => {
				const grants = await this.authorization.effectiveInTransaction(tx, context);
				if (!grants.has(permission.stockRead))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				const rows = await tx.$queryRaw<StockAlertPage['items']>`
				SELECT balance.product_id AS "productId", balance.branch_id AS "branchId",
					product.name AS "productName", product.unit, branch.code, branch.name, true AS active,
					${expiryFields}
				FROM public.organization_stock_balances balance
				JOIN public.organization_catalog_items product
					ON product.organization_id = balance.organization_id AND product.id = balance.product_id
				JOIN public.organization_branches branch
					ON branch.organization_id = balance.organization_id AND branch.id = balance.branch_id
				${expirySummary}
				WHERE balance.organization_id = ${organizationId}::uuid
					AND product.archived_at IS NULL AND branch.archived_at IS NULL
					${
						query.afterProduct && query.afterBranch
							? Prisma.sql`
						AND (balance.product_id, balance.branch_id) > (${query.afterProduct}::uuid, ${query.afterBranch}::uuid)
					`
							: Prisma.empty
					}
					AND (expiry.expired > 0 OR expiry.expiring > 0 OR balance.quantity - expiry.expired <= balance.low_stock_threshold)
				ORDER BY balance.product_id, balance.branch_id LIMIT ${pageSize + 1}
			`;
				return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
			},
			budget,
		);
	}

	post(context: TenantSecurityContext, productId: string, input: PostStockMovement): Promise<void> {
		return this.postMovement(context, productId, input);
	}

	importDemoMovement(
		context: TenantSecurityContext,
		productId: string,
		input: PostStockMovement,
		history: InventoryDemoHistory,
	): Promise<void> {
		assertInventoryDemoContext(context);
		return this.postMovement(context, productId, input, history);
	}

	private postMovement(
		context: TenantSecurityContext,
		productId: string,
		input: PostStockMovement,
		history?: InventoryDemoHistory,
	): Promise<void> {
		const { organizationId, membershipId, userId } = context;
		const id = input.operationId.toLowerCase();
		const source = input.source ?? null;
		const destination = input.destination ?? null;
		const expiresOn = input.expiresOn ?? null;
		const quantity = new Prisma.Decimal(input.quantity);
		const reason = input.reason.trim();
		const validDirection =
			(input.kind === 'receipt' && source === null && destination !== null) ||
			((input.kind === 'issue' || input.kind === 'waste') &&
				source !== null &&
				destination === null) ||
			(input.kind === 'transfer' &&
				source !== null &&
				destination !== null &&
				source !== destination);
		if (
			!validDirection ||
			!quantity.gt(0) ||
			!reason ||
			(expiresOn && input.kind !== 'receipt' && input.kind !== 'waste')
		)
			throw new ApiProblemException('VALIDATION_FAILED');
		const requestHash = createHash('sha256')
			.update(
				JSON.stringify([
					productId.toLowerCase(),
					membershipId,
					userId,
					input.kind,
					source,
					destination,
					quantity.toFixed(3),
					reason,
					...(expiresOn ? [expiresOn] : []),
					...(history ? [history.occurredAt.toISOString(), history.batch] : []),
				]),
			)
			.digest('hex');
		return this.transactions.run(
			{ organizationId },
			async (tx) => {
				const [organization] = await tx.$queryRaw<{ id: string }[]>`
				SELECT id FROM public.organizations WHERE id = ${organizationId}::uuid AND status = 'active' FOR SHARE
			`;
				if (!organization) throw new ApiProblemException('ORGANIZATION_UNAVAILABLE');
				const grants = await this.authorization.effectiveInTransaction(tx, context);
				if (!grants.has(permission.stockManage))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				// Serialize postings and catalog lifecycle edits for this product only.
				const [product] = await tx.$queryRaw<
					{ name: string; unit: string; kind: string; archivedAt: Date | null }[]
				>`
				SELECT name, unit, kind, archived_at AS "archivedAt" FROM public.organization_catalog_items
				WHERE organization_id = ${organizationId}::uuid AND id = ${productId}::uuid FOR UPDATE
			`;
				if (!product) throw new ApiProblemException('RESOURCE_NOT_FOUND');
				const key = { organizationId, id };
				const previous = await tx.organizationStockMovement.findUnique({
					where: { organizationId_id: key },
					select: { requestHash: true },
				});
				if (previous) {
					if (previous.requestHash !== requestHash)
						throw new ApiProblemException('STOCK_MOVEMENT_CONFLICT');
					return;
				}
				if (product.kind !== 'product' || product.archivedAt)
					throw new ApiProblemException('STOCK_RESOURCE_CONFLICT');
				const codes = [source, destination].filter((code): code is string => code !== null);
				const branches = await tx.organizationBranch.findMany({
					where: { organizationId, code: { in: codes }, archivedAt: null },
					select: { id: true, code: true },
				});
				if (branches.length !== codes.length)
					throw new ApiProblemException('STOCK_RESOURCE_CONFLICT');
				const sourceBranchId = branches.find((branch) => branch.code === source)?.id ?? null;
				const destinationBranchId =
					branches.find((branch) => branch.code === destination)?.id ?? null;
				const inserted = await tx.organizationStockMovement.createMany({
					data: {
						...key,
						productId,
						kind: input.kind,
						sourceBranchId,
						destinationBranchId,
						quantity,
						reason,
						actorMembershipId: membershipId,
						actorUserId: userId,
						requestHash,
						...(history ? { occurredAt: history.occurredAt } : {}),
					},
					skipDuplicates: true,
				});
				if (inserted.count !== 1) throw new ApiProblemException('STOCK_MOVEMENT_CONFLICT');
				const changes: BusinessChanges = {
					quantity: { before: null, after: `${quantity.toFixed(3)} ${product.unit}` },
					reason: { before: null, after: reason },
					movement: { before: null, after: id },
				};
				let sourceBefore: string | null = null;
				if (sourceBranchId && source) {
					changes.source = { before: null, after: source };
					const balance = await this.adjust(
						tx,
						organizationId,
						productId,
						sourceBranchId,
						quantity.negated(),
					);
					changes.sourceBalance = balance;
					sourceBefore = balance.before;
				}
				if (destinationBranchId && destination) {
					changes.destination = { before: null, after: destination };
					changes.destinationBalance = await this.adjust(
						tx,
						organizationId,
						productId,
						destinationBranchId,
						quantity,
					);
				}
				await this.expiry.apply(tx, {
					organizationId,
					productId,
					movementId: id,
					source: sourceBranchId,
					destination: destinationBranchId,
					sourceBefore,
					expiresOn,
					kind: input.kind,
					quantity,
					...(history ? { occurredAt: history.occurredAt } : {}),
				});
				if (expiresOn || input.kind === 'waste') {
					changes.expiry = { before: null, after: expiresOn ?? 'Undated stock' };
				}
				if (history) {
					changes.importBatch = { before: null, after: history.batch };
					changes.importedAt = { before: null, after: new Date().toISOString() };
				}
				await this.audit.record(tx, context, {
					action: auditAction[input.kind],
					resourceId: id,
					resourceName: product.name,
					changes,
					...(history ? { occurredAt: history.occurredAt } : {}),
				});
			},
			{ ...budget, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
		);
	}

	setThreshold(
		context: TenantSecurityContext,
		productId: string,
		input: StockThresholdInput,
	): Promise<void> {
		const { organizationId } = context;
		const threshold = input.quantity === null ? null : new Prisma.Decimal(input.quantity);
		return this.transactions.run(
			{ organizationId },
			async (tx) => {
				const [organization] = await tx.$queryRaw<{ id: string }[]>`
				SELECT id FROM public.organizations WHERE id = ${organizationId}::uuid AND status = 'active' FOR SHARE
			`;
				if (!organization) throw new ApiProblemException('ORGANIZATION_UNAVAILABLE');
				const grants = await this.authorization.effectiveInTransaction(tx, context);
				if (!grants.has(permission.stockManage))
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				const [product] = await tx.$queryRaw<{ name: string }[]>`
				SELECT name FROM public.organization_catalog_items
				WHERE organization_id = ${organizationId}::uuid AND id = ${productId}::uuid
					AND kind = 'product' AND archived_at IS NULL FOR UPDATE
			`;
				const branch = await tx.organizationBranch.findFirst({
					where: { organizationId, code: input.branch, archivedAt: null },
					select: { id: true },
				});
				if (!product || !branch) throw new ApiProblemException('STOCK_RESOURCE_CONFLICT');
				const key = { organizationId, productId, branchId: branch.id };
				const where = { organizationId_productId_branchId: key };
				const balance = await tx.organizationStockBalance.findUnique({
					where,
					select: { lowStockThreshold: true },
				});
				const before = balance?.lowStockThreshold?.toFixed(3) ?? null;
				const after = threshold?.toFixed(3) ?? null;
				if (before === after) return;
				await tx.organizationStockBalance.upsert({
					where,
					create: { ...key, quantity: 0, lowStockThreshold: threshold },
					update: { lowStockThreshold: threshold },
				});
				await this.audit.record(tx, context, {
					action: 'stock_threshold_changed',
					resourceId: productId,
					resourceName: product.name,
					changes: {
						branch: { before: null, after: input.branch },
						lowStockThreshold: { before, after },
					},
				});
			},
			{ ...budget, isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
		);
	}

	private async adjust(
		tx: Prisma.TransactionClient,
		organizationId: string,
		productId: string,
		branchId: string,
		amount: Prisma.Decimal,
	) {
		const key = { organizationId, productId, branchId };
		const where = { organizationId_productId_branchId: key };
		const existing = await tx.organizationStockBalance.findUnique({
			where,
			select: { quantity: true },
		});
		const before = existing?.quantity ?? new Prisma.Decimal(0);
		const after = before.plus(amount);
		if (after.lt(0)) throw new ApiProblemException('STOCK_INSUFFICIENT');
		if (after.gt(maxQuantity)) throw new ApiProblemException('STOCK_LIMIT_EXCEEDED');
		await tx.organizationStockBalance.upsert({
			where,
			create: { ...key, quantity: after },
			update: { quantity: after },
		});
		return { before: before.toFixed(3), after: after.toFixed(3) };
	}
}
