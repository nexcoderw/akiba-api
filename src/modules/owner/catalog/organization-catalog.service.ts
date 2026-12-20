import { Injectable } from '@nestjs/common';
import { Prisma, TenantTransactionService } from '@nexcoderw/akiba-db';

import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import { databaseErrorCode } from '../../../common/errors/database-error-code.js';
import {
	assertInventoryDemoContext,
	type InventoryDemoHistory,
} from '../inventory/inventory-demo-history.js';
import { OrganizationAuthorizationService } from '../tenant/organization-authorization.service.js';
import {
	ORGANIZATION_PERMISSION as permission,
	type OrganizationPermission,
} from '../tenant/organization-permission.constants.js';
import type { TenantSecurityContext } from '../tenant/tenant-security-context.js';
import {
	OrganizationBusinessAuditService,
	type BusinessChanges,
} from './organization-business-audit.service.js';
import type {
	BusinessAuditPage,
	BusinessAuditQuery,
	CatalogItemInput,
	CatalogItemUpdate,
	CatalogPageQuery,
} from './organization-catalog.dto.js';

const pageSize = 25;
const budget = { maxWait: 5_000, timeout: 10_000 };
const itemFields = {
	id: true,
	name: true,
	kind: true,
	sku: true,
	unit: true,
	price: true,
	currency: true,
	archivedAt: true,
	version: true,
} as const;
type Item = Prisma.OrganizationCatalogItemGetPayload<{ select: typeof itemFields }>;
type Values = Record<'name' | 'kind' | 'sku' | 'unit' | 'price' | 'currency', string | null>;

function values(row: Omit<Item, 'id' | 'archivedAt' | 'version'>): Values {
	return {
		name: row.name,
		kind: row.kind,
		sku: row.sku,
		unit: row.unit,
		price: row.price.toFixed(2),
		currency: row.currency,
	};
}

function inputValues(input: CatalogItemInput) {
	return {
		name: input.name.trim(),
		kind: input.kind,
		unit: input.unit.trim(),
		sku: input.sku?.toUpperCase() ?? null,
		price: new Prisma.Decimal(input.price),
		currency: input.currency,
	};
}

function changes(before: Values | null, after: Values): BusinessChanges {
	const result: BusinessChanges = {};
	for (const field of ['name', 'kind', 'sku', 'unit', 'price', 'currency'] as const) {
		const oldValue = before?.[field] ?? null;
		if (oldValue !== after[field]) result[field] = { before: oldValue, after: after[field] };
	}
	return result;
}

function prefix(query: string) {
	return query.replace(/[\\%_]/gu, '\\$&') + '%';
}

@Injectable()
export class OrganizationCatalogService {
	constructor(
		private readonly transactions: TenantTransactionService,
		private readonly authorization: OrganizationAuthorizationService,
		private readonly audit: OrganizationBusinessAuditService,
	) {}

	list(context: TenantSecurityContext, query: CatalogPageQuery) {
		return this.run(context, permission.catalogRead, async (tx, grants) => {
			const term = query.q?.trim();
			const status = query.status ?? 'active';
			// Keep these predicates aligned with the tenant/cursor and prefix indexes.
			const items = await tx.$queryRaw<Item[]>`
				SELECT id, name, kind, sku, unit, price, currency, archived_at AS "archivedAt", version
				FROM public.organization_catalog_items
				WHERE organization_id = ${context.organizationId}::uuid
				${query.after ? Prisma.sql`AND id > ${query.after}::uuid` : Prisma.empty}
				${query.kind ? Prisma.sql`AND kind = ${query.kind}` : Prisma.empty}
				${status === 'all' ? Prisma.empty : status === 'archived' ? Prisma.sql`AND archived_at IS NOT NULL` : Prisma.sql`AND archived_at IS NULL`}
				${term ? Prisma.sql`AND (lower(name) LIKE lower(${prefix(term)}) OR sku LIKE ${prefix(term.toUpperCase())})` : Prisma.empty}
				ORDER BY id LIMIT ${pageSize + 1}
			`;
			const page = items.slice(0, pageSize);
			return {
				items: page.map((row) => ({ ...row, price: row.price.toFixed(2) })),
				next: items.length > pageSize ? (page.at(-1)?.id ?? null) : null,
				canManage: grants.has(permission.catalogManage),
			};
		});
	}

	async create(context: TenantSecurityContext, input: CatalogItemInput): Promise<void> {
		await this.createItem(context, input);
	}

	importDemoProduct(
		context: TenantSecurityContext,
		input: CatalogItemInput,
		history: InventoryDemoHistory & { readonly productId: string },
	): Promise<string> {
		assertInventoryDemoContext(context);
		return this.createItem(context, input, history);
	}

	private createItem(
		context: TenantSecurityContext,
		input: CatalogItemInput,
		history?: InventoryDemoHistory & { readonly productId: string },
	): Promise<string> {
		return this.run(
			context,
			permission.catalogManage,
			async (tx) => {
				const data = inputValues(input);
				if (history) {
					const previous = await tx.organizationCatalogItem.findFirst({
						where: { organizationId: context.organizationId, id: history.productId },
						select: { ...itemFields, createdAt: true },
					});
					if (previous) {
						if (
							previous.archivedAt ||
							previous.version !== 1 ||
							previous.createdAt.getTime() !== history.occurredAt.getTime() ||
							Object.keys(changes(values(previous), values(data))).length > 0
						) {
							throw new ApiProblemException('CATALOG_SKU_CONFLICT');
						}
						return previous.id;
					}
				}
				const item = await tx.organizationCatalogItem.create({
					data: {
						...data,
						organizationId: context.organizationId,
						...(history ? { id: history.productId, createdAt: history.occurredAt } : {}),
					},
					select: itemFields,
				});
				const auditChanges = changes(null, values(item));
				if (history) {
					auditChanges.importBatch = { before: null, after: history.batch };
					auditChanges.importedAt = { before: null, after: new Date().toISOString() };
				}
				await this.audit.record(tx, context, {
					action: 'catalog_item_created',
					resourceId: item.id,
					resourceName: item.name,
					changes: auditChanges,
					...(history ? { occurredAt: history.occurredAt } : {}),
				});
				return item.id;
			},
			true,
		);
	}

	update(context: TenantSecurityContext, id: string, input: CatalogItemUpdate): Promise<void> {
		return this.run(
			context,
			permission.catalogManage,
			async (tx) => {
				const where = { organizationId: context.organizationId, id };
				const current = await tx.organizationCatalogItem.findFirst({ where, select: itemFields });
				if (!current) throw new ApiProblemException('RESOURCE_NOT_FOUND');
				if (current.archivedAt || current.version !== input.expectedVersion)
					throw new ApiProblemException('PRECONDITION_FAILED');
				const inputData = inputValues(input);
				const delta = changes(values(current), values(inputData));
				if (!Object.keys(delta).length) return;
				if (current.kind !== inputData.kind || current.unit !== inputData.unit) {
					await this.lockItem(tx, context.organizationId, id);
					const movement = await tx.organizationStockMovement.findFirst({
						where: { organizationId: context.organizationId, productId: id },
						select: { id: true },
					});
					if (movement) throw new ApiProblemException('STOCK_RESOURCE_CONFLICT');
				}
				const updated = await tx.organizationCatalogItem.updateMany({
					where: { ...where, version: input.expectedVersion, archivedAt: null },
					data: { ...inputData, version: { increment: 1 } },
				});
				if (updated.count !== 1) throw new ApiProblemException('PRECONDITION_FAILED');
				await this.audit.record(tx, context, {
					action: 'catalog_item_edited',
					resourceId: id,
					resourceName: inputData.name,
					changes: delta,
				});
			},
			true,
		);
	}

	archive(context: TenantSecurityContext, id: string, version: number): Promise<void> {
		return this.run(
			context,
			permission.catalogManage,
			async (tx) => {
				const where = { organizationId: context.organizationId, id };
				const [item] = await this.lockItem(tx, context.organizationId, id);
				if (!item) throw new ApiProblemException('RESOURCE_NOT_FOUND');
				if (item.archivedAt || item.version !== version)
					throw new ApiProblemException('PRECONDITION_FAILED');
				const balance = await tx.organizationStockBalance.findFirst({
					where: { organizationId: context.organizationId, productId: id, quantity: { gt: 0 } },
					select: { branchId: true },
				});
				if (balance) throw new ApiProblemException('STOCK_RESOURCE_CONFLICT');
				const updated = await tx.organizationCatalogItem.updateMany({
					where: { ...where, version, archivedAt: null },
					data: { archivedAt: new Date(), version: { increment: 1 } },
				});
				if (updated.count !== 1) throw new ApiProblemException('PRECONDITION_FAILED');
				await this.audit.record(tx, context, {
					action: 'catalog_item_archived',
					resourceId: id,
					resourceName: item.name,
					changes: { status: { before: 'Active', after: 'Archived' } },
				});
			},
			true,
		);
	}

	businessActivity(
		context: TenantSecurityContext,
		query: BusinessAuditQuery,
	): Promise<BusinessAuditPage> {
		return this.run(context, permission.businessAuditRead, async (tx) => {
			const organizationId = context.organizationId;
			const q = query.q?.trim();
			if (query.from && query.to && query.from > query.to)
				throw new ApiProblemException('VALIDATION_FAILED');
			const start = query.from ? new Date(`${query.from}T00:00:00+02:00`) : null;
			const end = query.to ? new Date(Date.parse(`${query.to}T00:00:00+02:00`) + 86_400_000) : null;
			const events = await tx.$queryRaw<BusinessAuditPage['events']>`
				SELECT id, actor_name AS "actorName", actor_membership_id AS "actorMembershipId",
					action, resource_name AS "resourceName",
					occurred_at AS "occurredAt", changes
				FROM public.organization_business_audit_events
				WHERE organization_id = ${organizationId}::uuid
				${query.action ? Prisma.sql`AND action = ${query.action}` : Prisma.empty}
				${start ? Prisma.sql`AND occurred_at >= ${start}` : Prisma.empty}
				${end ? Prisma.sql`AND occurred_at < ${end}` : Prisma.empty}
				${q ? Prisma.sql`AND (lower(resource_name) LIKE lower(${prefix(q)}) OR lower(actor_name) LIKE lower(${prefix(q)}))` : Prisma.empty}
				${
					query.after
						? Prisma.sql`AND (occurred_at, id) < (
					SELECT occurred_at, id FROM public.organization_business_audit_events
					WHERE organization_id = ${organizationId}::uuid AND id = ${query.after}::uuid
				)`
						: Prisma.empty
				}
				ORDER BY occurred_at DESC, id DESC LIMIT ${pageSize + 1}
			`;
			const page = events.slice(0, pageSize);
			return { events: page, next: events.length > pageSize ? (page.at(-1)?.id ?? null) : null };
		});
	}

	private lockItem(
		tx: Prisma.TransactionClient,
		organizationId: string,
		id: string,
	): Promise<Pick<Item, 'name' | 'archivedAt' | 'version'>[]> {
		return tx.$queryRaw<Pick<Item, 'name' | 'archivedAt' | 'version'>[]>`
			SELECT name, archived_at AS "archivedAt", version FROM public.organization_catalog_items
			WHERE organization_id = ${organizationId}::uuid AND id = ${id}::uuid FOR UPDATE
		`;
	}

	private async run<T>(
		context: TenantSecurityContext,
		required: OrganizationPermission,
		work: (tx: Prisma.TransactionClient, grants: ReadonlySet<OrganizationPermission>) => Promise<T>,
		write = false,
	): Promise<T> {
		const { organizationId } = context;
		try {
			return await this.transactions.run(
				{ organizationId },
				async (tx) => {
					if (write) {
						const [organization] = await tx.$queryRaw<{ id: string }[]>`
						SELECT id FROM public.organizations
						WHERE id = ${organizationId}::uuid AND status = 'active' FOR SHARE
					`;
						if (!organization) throw new ApiProblemException('ORGANIZATION_UNAVAILABLE');
					}
					const grants = await this.authorization.effectiveInTransaction(tx, context);
					if (!grants.has(required)) throw new ApiProblemException('ORGANIZATION_ACCESS_DENIED');
					return work(tx, grants);
				},
				budget,
			);
		} catch (error: unknown) {
			if (write && databaseErrorCode(error) === 'P2002')
				throw new ApiProblemException('CATALOG_SKU_CONFLICT');
			throw error;
		}
	}
}
