import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import type { CatalogItemInput } from '../catalog/organization-catalog.dto.js';
import { OrganizationCatalogService } from '../catalog/organization-catalog.service.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import { ORGANIZATION_PERMISSION as permission } from '../tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import { assertInventoryDemoContext, InventoryDemoAccessError } from './inventory-demo-history.js';
import { OrganizationInventoryService } from './organization-inventory.service.js';

export interface InventoryDemoDataset {
	readonly summary: { readonly dataset: string };
	readonly products: readonly (CatalogItemInput & { sku: string; createdAt: string })[];
	readonly movements: readonly {
		operationId: string;
		sku: string;
		kind: 'receipt' | 'issue';
		branch: string;
		quantity: string;
		reason: string;
		occurredAt: string;
		expiresOn: string | null;
	}[];
	readonly balances: readonly {
		sku: string;
		branch: string;
		onHand: string;
		lots: readonly { expiresOn: string; quantity: string }[];
	}[];
}

export class InventoryDemoImportError extends Error {}

/** Use stable, tenant-bound product IDs so a pre-existing SKU cannot be mistaken for seed data. */
export function inventoryDemoProductId(organizationId: string, batch: string, sku: string): string {
	const hash = createHash('sha256')
		.update(JSON.stringify([organizationId, batch, sku]))
		.digest('hex');
	return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

const budget = { maxWait: 5_000, timeout: 15_000 };
const concurrentProducts = 3;

@Injectable()
export class InventoryDemoImportService {
	constructor(
		private readonly transactions: TenantTransactionService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly catalog: OrganizationCatalogService,
		private readonly inventory: OrganizationInventoryService,
	) {}

	async run(
		context: TenantSecurityContext,
		dataset: InventoryDemoDataset,
		limit: number,
	): Promise<{ products: number; movements: number; reconciledBalances: number }> {
		assertInventoryDemoContext(context);
		const { organizationId } = context;
		const batch = dataset.summary.dataset;
		const allProducts = new Map(
			dataset.products.map((product) => [
				product.sku,
				inventoryDemoProductId(organizationId, batch, product.sku),
			]),
		);
		const allMovements = new Set(dataset.movements.map(({ operationId }) => operationId));
		const branchCodes = [...new Set(dataset.balances.map(({ branch }) => branch))];
		const products = dataset.products.slice(0, limit);
		const skus = new Set(products.map(({ sku }) => sku));
		const selectedMovements = dataset.movements.filter(({ sku }) => skus.has(sku));
		const now = Date.now();
		if (selectedMovements.some(({ occurredAt }) => Date.parse(occurredAt) > now)) {
			throw new InventoryDemoImportError(
				'The demo includes movements later than the current time.',
			);
		}
		const movementsBySku = new Map<string, InventoryDemoDataset['movements'][number][]>();
		for (const movement of selectedMovements) {
			const group = movementsBySku.get(movement.sku) ?? [];
			group.push(movement);
			movementsBySku.set(movement.sku, group);
		}

		await this.transactions.run(
			{ organizationId },
			async (tx) => {
				const grants = await this.authorization.effectiveInTransaction(tx, context);
				if (!grants.has(permission.catalogManage) || !grants.has(permission.stockManage)) {
					throw new InventoryDemoAccessError(
						'The current demo owner must have catalog and stock management permissions.',
					);
				}
				const branches = await tx.organizationBranch.count({
					where: { organizationId, code: { in: branchCodes }, archivedAt: null },
				});
				if (branches !== branchCodes.length) {
					throw new InventoryDemoImportError(
						'Create all three active demo branches before importing.',
					);
				}
				const existingProducts = await tx.organizationCatalogItem.findMany({
					where: { organizationId },
					select: { id: true, sku: true },
					take: allProducts.size + 1,
				});
				const existingMovements = await tx.organizationStockMovement.findMany({
					where: { organizationId },
					select: { id: true, actorMembershipId: true },
					take: allMovements.size + 1,
				});
				if (
					existingProducts.some(({ id, sku }) => !sku || allProducts.get(sku) !== id) ||
					existingMovements.some(
						({ id, actorMembershipId }) =>
							!allMovements.has(id) || actorMembershipId !== context.membershipId,
					)
				) {
					throw new InventoryDemoImportError(
						'The demo tenant contains other records or a different import actor.',
					);
				}
			},
			budget,
		);

		for (let offset = 0; offset < products.length; offset += concurrentProducts) {
			const group = products.slice(offset, offset + concurrentProducts);
			const results = await Promise.allSettled(
				group.map(async (product) => {
					const productId = await this.catalog.importDemoProduct(context, product, {
						batch,
						occurredAt: new Date(product.createdAt),
						productId: inventoryDemoProductId(organizationId, batch, product.sku),
					});
					for (const movement of movementsBySku.get(product.sku) ?? []) {
						await this.inventory.importDemoMovement(
							context,
							productId,
							{
								operationId: movement.operationId,
								kind: movement.kind,
								quantity: movement.quantity,
								reason: movement.reason,
								...(movement.kind === 'receipt'
									? { destination: movement.branch }
									: { source: movement.branch }),
								...(movement.expiresOn ? { expiresOn: movement.expiresOn } : {}),
							},
							{ batch, occurredAt: new Date(movement.occurredAt) },
						);
					}
				}),
			);
			const failed = results.find((result) => result.status === 'rejected');
			if (failed) {
				const cause: unknown = failed.reason;
				throw new InventoryDemoImportError('A demo product import failed. Rerun to resume.', {
					cause,
				});
			}
		}

		const expectedBalances = dataset.balances.filter(({ sku }) => skus.has(sku));
		const productIds = products.map(({ sku }) =>
			inventoryDemoProductId(organizationId, batch, sku),
		);
		await this.reconcile(context, productIds, selectedMovements, expectedBalances);
		return {
			products: products.length,
			movements: selectedMovements.length,
			reconciledBalances: expectedBalances.length,
		};
	}

	private async reconcile(
		context: TenantSecurityContext,
		productIds: string[],
		movements: InventoryDemoDataset['movements'],
		balances: InventoryDemoDataset['balances'],
	): Promise<void> {
		const { organizationId } = context;
		const expected = new Map(balances.map((row) => [`${row.sku}:${row.branch}`, row]));
		await this.transactions.run(
			{ organizationId },
			async (tx) => {
				const grants = await this.authorization.effectiveInTransaction(tx, context);
				if (!grants.has(permission.stockRead)) {
					throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
				}
				const where = { organizationId, productId: { in: productIds } };
				const rows = await tx.organizationStockBalance.findMany({
					where,
					take: balances.length + 1,
					select: {
						quantity: true,
						product: { select: { sku: true } },
						branch: { select: { code: true } },
						expiryBalances: {
							where: { quantity: { gt: 0 } },
							select: { expiresOn: true, quantity: true },
						},
					},
				});
				for (const row of rows) {
					const key = `${row.product.sku ?? ''}:${row.branch.code}`;
					const planned = expected.get(key);
					const plannedLots = new Map(planned?.lots.map((lot) => [lot.expiresOn, lot.quantity]));
					if (
						!planned ||
						!row.quantity.eq(planned.onHand) ||
						row.expiryBalances.length !== plannedLots.size ||
						row.expiryBalances.some(
							(lot) =>
								lot.quantity.toFixed(3) !==
								plannedLots.get(lot.expiresOn.toISOString().slice(0, 10)),
						)
					) {
						throw new InventoryDemoImportError(
							'A demo stock balance or dated lot differs from the export.',
						);
					}
					expected.delete(key);
				}
				const movementCount = await tx.organizationStockMovement.count({ where });
				const auditCount = await tx.organizationBusinessAuditEvent.count({
					where: {
						organizationId,
						actorMembershipId: context.membershipId,
						resourceId: { in: [...productIds, ...movements.map(({ operationId }) => operationId)] },
					},
				});
				if (
					expected.size ||
					movementCount !== movements.length ||
					auditCount !== movements.length + productIds.length
				) {
					throw new InventoryDemoImportError('Demo records failed post-import reconciliation.');
				}
			},
			budget,
		);
	}
}
