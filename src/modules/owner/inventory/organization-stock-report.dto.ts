import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, Length, Matches } from 'class-validator';

const branchCode = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const calendarDay = /^(?!0000)[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;

class StockBranchQuery {
	@ApiProperty({ maxLength: 48, example: 'kimihurura' })
	@Length(1, 48)
	@Matches(branchCode)
	branch!: string;
}

export class StockReportQuery extends StockBranchQuery {
	@ApiProperty({ format: 'date', description: 'First included day in Kigali.' })
	@Matches(calendarDay)
	@IsDateString({ strict: true })
	from!: string;

	@ApiProperty({
		format: 'date',
		description: 'Last included day in Kigali. The range may contain up to 90 days.',
	})
	@Matches(calendarDay)
	@IsDateString({ strict: true })
	to!: string;
}

export class StockReconciliationQuery extends StockBranchQuery {
	@ApiPropertyOptional({
		format: 'date',
		description: 'Last expiry date from the preceding differences page.',
	})
	@IsOptional()
	@Matches(calendarDay)
	@IsDateString({ strict: true })
	after?: string;
}

class StockReportContext {
	@ApiProperty()
	productName!: string;

	@ApiProperty()
	branchName!: string;

	@ApiProperty()
	unit!: string;

	@ApiProperty({ type: String, format: 'date-time' })
	checkedAt!: Date;
}

export class StockReport extends StockReportContext {
	@ApiProperty({ format: 'date' })
	from!: string;

	@ApiProperty({ format: 'date' })
	to!: string;

	@ApiProperty({ example: '15' })
	movementCount!: string;

	@ApiProperty({ example: '10.500' })
	received!: string;

	@ApiProperty({ example: '1.000' })
	issued!: string;

	@ApiProperty({ example: '2.000' })
	transferredIn!: string;

	@ApiProperty({ example: '1.000' })
	transferredOut!: string;

	@ApiProperty({ example: '0.500' })
	wasted!: string;

	@ApiProperty({ example: '10.000' })
	netChange!: string;
}

class StockLotDifference {
	@ApiProperty({ format: 'date' })
	expiresOn!: string;

	@ApiProperty({ example: '1.250' })
	expected!: string;

	@ApiProperty({ example: '0.750' })
	recorded!: string;
}

export class StockReconciliation extends StockReportContext {
	@ApiProperty()
	consistent!: boolean;

	@ApiProperty()
	invalidDatedBalance!: boolean;

	@ApiProperty({ example: '1.250' })
	expected!: string;

	@ApiProperty({ example: '0.750' })
	recorded!: string;

	@ApiProperty({ example: '0.500' })
	expectedDated!: string;

	@ApiProperty({ example: '0.500' })
	recordedDated!: string;

	@ApiProperty({ example: '2' })
	lotMismatchCount!: string;

	@ApiProperty({ type: [StockLotDifference] })
	lotDifferences!: StockLotDifference[];

	@ApiProperty({ type: String, format: 'date', nullable: true })
	next!: string | null;
}
