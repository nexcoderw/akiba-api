import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	IsDateString,
	IsIn,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Length,
	Matches,
	Max,
	Min,
} from 'class-validator';

const currencies = Intl.supportedValuesOf('currency');
const kinds = ['product', 'service'] as const;
const statuses = ['active', 'archived', 'all'] as const;
export const catalogActions = [
	'catalog_item_created',
	'catalog_item_edited',
	'catalog_item_archived',
	'stock_received',
	'stock_issued',
	'stock_transferred',
	'stock_wasted',
	'stock_threshold_changed',
] as const;

export class CatalogPageQuery {
	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	after?: string;

	@ApiPropertyOptional({ maxLength: 80 })
	@IsOptional()
	@IsString()
	@Length(1, 80)
	@Matches(/^[^\p{Cc}\p{Cs}]+$/u)
	q?: string;

	@ApiPropertyOptional({ enum: [...kinds] })
	@IsOptional()
	@IsIn(kinds)
	kind?: (typeof kinds)[number];

	@ApiPropertyOptional({ enum: [...statuses], default: 'active' })
	@IsOptional()
	@IsIn(statuses)
	status?: (typeof statuses)[number];
}

export class CatalogItemInput {
	@ApiProperty({ maxLength: 160 })
	@IsString()
	@Length(1, 160)
	@Matches(/^[^\p{Cc}\p{Cs}]+$/u)
	@Matches(/\S/u)
	name!: string;

	@ApiProperty({ enum: [...kinds] })
	@IsIn(kinds)
	kind!: (typeof kinds)[number];

	@ApiPropertyOptional({ nullable: true, maxLength: 48 })
	@IsOptional()
	@IsString()
	@Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/u)
	sku?: string | null;

	@ApiProperty({ maxLength: 32, example: 'each' })
	@IsString()
	@Length(1, 32)
	@Matches(/^[^\p{Cc}\p{Cs}]+$/u)
	@Matches(/\S/u)
	unit!: string;

	@ApiProperty({ type: String, example: '2500.00' })
	@IsString()
	@Matches(/^(?:0|[1-9][0-9]{0,12})(?:\.[0-9]{1,2})?$/u)
	price!: string;

	@ApiProperty({ example: 'RWF' })
	@IsString()
	@Matches(/^[A-Z]{3}$/u)
	@IsIn(currencies, { message: 'Choose a supported currency.' })
	currency!: string;
}

export class CatalogVersion {
	@ApiProperty({ minimum: 1, maximum: 2_147_483_646 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedVersion!: number;
}

export class CatalogItemUpdate extends CatalogItemInput {
	@ApiProperty({ minimum: 1, maximum: 2_147_483_646 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedVersion!: number;
}

export class BusinessAuditQuery {
	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	after?: string;

	@ApiPropertyOptional({ maxLength: 80 })
	@IsOptional()
	@IsString()
	@Length(1, 80)
	@Matches(/^[^\p{Cc}\p{Cs}]+$/u)
	q?: string;

	@ApiPropertyOptional({ enum: [...catalogActions] })
	@IsOptional()
	@IsIn(catalogActions)
	action?: (typeof catalogActions)[number];

	@ApiPropertyOptional({ format: 'date', description: 'First included day in Kigali.' })
	@IsOptional()
	@Matches(/^\d{4}-\d{2}-\d{2}$/u)
	@IsDateString({ strict: true })
	from?: string;

	@ApiPropertyOptional({ format: 'date', description: 'Last included day in Kigali.' })
	@IsOptional()
	@Matches(/^\d{4}-\d{2}-\d{2}$/u)
	@IsDateString({ strict: true })
	to?: string;
}

class CatalogItemView {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty()
	name!: string;

	@ApiProperty({ enum: [...kinds] })
	kind!: string;

	@ApiProperty({ type: String, nullable: true })
	sku!: string | null;

	@ApiProperty()
	unit!: string;

	@ApiProperty({ example: '2500.00' })
	price!: string;

	@ApiProperty({ example: 'RWF' })
	currency!: string;

	@ApiProperty({ type: String, format: 'date-time', nullable: true })
	archivedAt!: Date | null;

	@ApiProperty()
	version!: number;
}

export class CatalogPage {
	@ApiProperty({ type: [CatalogItemView] })
	items!: CatalogItemView[];

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	next!: string | null;

	@ApiProperty()
	canManage!: boolean;
}

class BusinessAuditEventView {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ format: 'uuid' })
	actorMembershipId!: string;

	@ApiProperty()
	actorName!: string;

	@ApiProperty({ example: 'catalog_item_edited' })
	action!: string;

	@ApiProperty()
	resourceName!: string;

	@ApiProperty({ type: String, format: 'date-time' })
	occurredAt!: Date;

	@ApiProperty({
		type: 'object',
		additionalProperties: {
			type: 'object',
			properties: {
				before: { type: 'string', nullable: true },
				after: { type: 'string', nullable: true },
			},
			required: ['before', 'after'],
		},
		example: { price: { before: '2500.00', after: '3000.00' } },
	})
	changes!: Record<string, { before: string | null; after: string | null }>;
}

export class BusinessAuditPage {
	@ApiProperty({ type: [BusinessAuditEventView] })
	events!: BusinessAuditEventView[];

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	next!: string | null;
}
