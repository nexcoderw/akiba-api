import { ApiProperty, ApiPropertyOptional, PickType } from '@nestjs/swagger';
import {
	IsDateString,
	IsIn,
	IsOptional,
	IsString,
	IsUUID,
	Length,
	Matches,
	ValidateIf,
} from 'class-validator';

import { CatalogPageQuery } from '../catalog/organization-catalog.dto.js';

export const stockKinds = ['receipt', 'issue', 'transfer', 'waste'] as const;
export type StockKind = (typeof stockKinds)[number];
const branchCode = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const calendarDay = /^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;
const stockQuantity = /^(?:0|[1-9][0-9]{0,14})(?:\.[0-9]{1,3})?$/u;

export class StockProductQuery extends PickType(CatalogPageQuery, ['after', 'q']) {}

class StockProductView {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty()
	name!: string;

	@ApiProperty({ type: String, nullable: true })
	sku!: string | null;

	@ApiProperty()
	unit!: string;
}

export class StockProductPage {
	@ApiProperty({ type: [StockProductView] })
	items!: StockProductView[];

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	next!: string | null;
}

export class StockQuery {
	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID('4')
	after?: string;

	@ApiPropertyOptional({ maxLength: 48 })
	@IsOptional()
	@IsString()
	@Length(1, 48)
	@Matches(branchCode)
	branchAfter?: string;

	@ApiPropertyOptional({ maxLength: 48 })
	@IsOptional()
	@Length(1, 48)
	@Matches(branchCode)
	lotBranch?: string;

	@ApiPropertyOptional({ format: 'date' })
	@IsOptional()
	@Matches(calendarDay)
	@IsDateString({ strict: true })
	lotAfter?: string;
}

export class PostStockMovement {
	@ApiProperty({ format: 'uuid', description: 'Reuse this key for retries of the same movement.' })
	@IsUUID('4')
	operationId!: string;

	@ApiProperty({ enum: [...stockKinds] })
	@IsIn(stockKinds)
	kind!: StockKind;

	@ApiPropertyOptional({ maxLength: 48, example: 'kimihurura' })
	@IsOptional()
	@IsString()
	@Length(1, 48)
	@Matches(branchCode)
	source?: string;

	@ApiPropertyOptional({ maxLength: 48, example: 'remera' })
	@IsOptional()
	@IsString()
	@Length(1, 48)
	@Matches(branchCode)
	destination?: string;

	@ApiProperty({
		example: '12.500',
		description: 'Positive decimal quantity with up to three fractional digits.',
	})
	@IsString()
	@Matches(stockQuantity)
	quantity!: string;

	@ApiPropertyOptional({
		format: 'date',
		description: 'Expiry date for a receipt or a dated waste movement.',
	})
	@IsOptional()
	@Matches(calendarDay)
	@IsDateString({ strict: true })
	expiresOn?: string;

	@ApiProperty({ maxLength: 160 })
	@IsString()
	@Length(1, 160)
	@Matches(/^[^\p{Cc}\p{Cs}]+$/u)
	@Matches(/\S/u)
	reason!: string;
}

export class StockBranchView {
	@ApiProperty()
	code!: string;

	@ApiProperty()
	name!: string;

	@ApiProperty({ example: '12.500' })
	quantity!: string;

	@ApiProperty()
	active!: boolean;

	@ApiProperty()
	usable!: string;

	@ApiProperty()
	expired!: string;

	@ApiProperty()
	expiring!: string;

	@ApiProperty({ type: String, nullable: true })
	threshold!: string | null;

	@ApiProperty()
	lowStock!: boolean;
}

export class StockThresholdInput {
	@ApiProperty({ maxLength: 48 })
	@Length(1, 48)
	@Matches(branchCode)
	branch!: string;

	@ApiProperty({
		type: String,
		nullable: true,
		description: 'Usable balance at or below which stock is low.',
	})
	@ValidateIf((_input: unknown, value: unknown) => value !== null)
	@IsString()
	@Matches(stockQuantity)
	quantity!: string | null;
}

class StockExpiryLot {
	@ApiProperty({ format: 'date' })
	expiresOn!: string;

	@ApiProperty()
	quantity!: string;
}

export class StockAlertQuery {
	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID('4')
	afterProduct?: string;

	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID('4')
	afterBranch?: string;
}

class StockAlertView extends StockBranchView {
	@ApiProperty({ format: 'uuid' })
	productId!: string;

	@ApiProperty({ format: 'uuid' })
	branchId!: string;

	@ApiProperty()
	productName!: string;

	@ApiProperty()
	unit!: string;
}

export class StockAlertPage {
	@ApiProperty({ type: [StockAlertView] })
	items!: StockAlertView[];

	@ApiProperty()
	hasMore!: boolean;
}

class StockMovementView {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ enum: [...stockKinds] })
	kind!: string;

	@ApiProperty({ type: String, nullable: true })
	source!: string | null;

	@ApiProperty({ type: String, nullable: true })
	destination!: string | null;

	@ApiProperty({ example: '12.500' })
	quantity!: string;

	@ApiProperty()
	reason!: string;

	@ApiProperty()
	actorName!: string;

	@ApiProperty({ type: String, format: 'date', nullable: true })
	earliestExpiry!: string | null;

	@ApiProperty()
	datedQuantity!: string;

	@ApiProperty({ type: String, format: 'date-time' })
	occurredAt!: Date;
}

export class StockDetail {
	@ApiProperty()
	name!: string;

	@ApiProperty()
	unit!: string;

	@ApiProperty()
	canPost!: boolean;

	@ApiProperty({ type: [StockBranchView] })
	branches!: StockBranchView[];

	@ApiProperty({ type: String, nullable: true })
	nextBranch!: string | null;

	@ApiProperty({ type: [StockMovementView] })
	movements!: StockMovementView[];

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	nextMovement!: string | null;

	@ApiProperty({ type: [StockExpiryLot] })
	expiryLots!: StockExpiryLot[];

	@ApiProperty({ type: String, format: 'date', nullable: true })
	nextLot!: string | null;
}
