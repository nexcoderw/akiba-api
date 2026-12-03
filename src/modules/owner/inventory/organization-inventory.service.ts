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
import type {
	PostStockMovement,
	StockDetail,
	StockProductPage,
	StockProductQuery,
	StockQuery,
} from './organization-inventory.dto.js';

const pageSize = 25;
const budget = { maxWait: 5_000, timeout: 10_000 };
const snapshot = { ...budget, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };
const maxQuantity = new Prisma.Decimal('999999999999999.999');
const auditAction = {
	receipt: 'stock_received',
	issue: 'stock_issued',
	transfer: 'stock_transferred',
} as const;

@Injectable()
export class OrganizationInventoryService {
	constructor(
		private readonly transactions: TenantTransactionService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly audit: OrganizationBusinessAuditService,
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
					COALESCE(balance.quantity, 0::numeric(18,3))::text AS quantity
				FROM public.organization_branches branch
				LEFT JOIN public.organization_stock_balances balance
					ON balance.organization_id = branch.organization_id AND balance.branch_id = branch.id
					AND balance.product_id = ${productId}::uuid
				WHERE branch.organization_id = ${organizationId}::uuid
					AND (branch.archived_at IS NULL OR balance.branch_id IS NOT NULL)
					${query.branchAfter ? Prisma.sql`AND branch.code > ${query.branchAfter}` : Prisma.empty}
				ORDER BY branch.code LIMIT ${pageSize + 1}
			`;
				const movements = await tx.$queryRaw<StockDetail['movements']>`
				SELECT movement.id, movement.kind, source.code AS source, destination.code AS destination,
					movement.quantity::text AS quantity, movement.reason, movement.occurred_at AS "occurredAt",
					audit.actor_name AS "actorName"
				FROM public.organization_stock_movements movement
				JOIN public.organization_business_audit_events audit
					ON audit.organization_id = movement.organization_id AND audit.resource_id = movement.id
					AND audit.action IN ('stock_received', 'stock_issued', 'stock_transferred')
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
				return {
					name: product.name,
					unit: product.unit,
					canPost: !product.archivedAt && grants.has(permission.stockManage),
					branches: branchPage,
					nextBranch: branches.length > pageSize ? (branchPage.at(-1)?.code ?? null) : null,
					movements: movementPage,
					nextMovement: movements.length > pageSize ? (movementPage.at(-1)?.id ?? null) : null,
				};
			},
			snapshot,
		);
	}

	post(context: TenantSecurityContext, productId: string, input: PostStockMovement): Promise<void> {
		const { organizationId, membershipId, userId } = context;
		const id = input.operationId.toLowerCase();
		const source = input.source ?? null;
		const destination = input.destination ?? null;
		const quantity = new Prisma.Decimal(input.quantity);
		const reason = input.reason.trim();
		const validDirection =
			(input.kind === 'receipt' && source === null && destination !== null) ||
			(input.kind === 'issue' && source !== null && destination === null) ||
			(input.kind === 'transfer' &&
				source !== null &&
				destination !== null &&
				source !== destination);
		if (!validDirection || !quantity.gt(0) || !reason)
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
					},
					skipDuplicates: true,
				});
				if (inserted.count !== 1) throw new ApiProblemException('STOCK_MOVEMENT_CONFLICT');
				const changes: BusinessChanges = {
					quantity: { before: null, after: `${quantity.toFixed(3)} ${product.unit}` },
					reason: { before: null, after: reason },
					movement: { before: null, after: id },
				};
				if (sourceBranchId && source) {
					changes.source = { before: null, after: source };
					changes.sourceBalance = await this.adjust(
						tx,
						organizationId,
						productId,
						sourceBranchId,
						quantity.negated(),
					);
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
				await this.audit.record(tx, context, {
					action: auditAction[input.kind],
					resourceId: id,
					resourceName: product.name,
					changes,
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
