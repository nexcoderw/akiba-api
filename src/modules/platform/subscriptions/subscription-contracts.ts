import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
	ArrayMaxSize,
	ArrayUnique,
	IsArray,
	IsISO8601,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Length,
	Matches,
	Max,
	Min,
	ValidateIf,
} from 'class-validator';

const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u;

export class SubscriptionDraftDto {
	@ApiProperty({ minLength: 1, maxLength: 120 })
	@IsString()
	@Length(1, 120)
	name!: string;

	@ApiProperty({ maxLength: 320 })
	@IsString()
	@Length(0, 320)
	description!: string;

	@ApiProperty({ type: [String], maxItems: 32 })
	@IsArray()
	@ArrayUnique()
	@ArrayMaxSize(32)
	@IsString({ each: true })
	@Matches(/^[a-z][a-z0-9_.]{2,95}$/u, { each: true })
	featureKeys!: string[];
}

export class CreateSubscriptionPlanDto extends SubscriptionDraftDto {
	@ApiProperty({ maxLength: 63, example: 'team' })
	@IsString()
	@Length(1, 63)
	@Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
	slug!: string;
}

export class CreateSubscriptionVersionDto extends SubscriptionDraftDto {
	@ApiProperty({ minimum: 1 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedVersion!: number;
}

export class SubscriptionRevisionDto {
	@ApiProperty({ minimum: 1 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedRevision!: number;
}

export class UpdateSubscriptionDraftDto extends SubscriptionDraftDto {
	@ApiProperty({ minimum: 1 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedRevision!: number;
}

export class AssignSubscriptionDto {
	@ApiProperty({ format: 'uuid' })
	@IsUUID()
	planVersionId!: string;

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	@ValidateIf((_object: object, value: unknown) => value !== null)
	@IsUUID()
	expectedAssignmentId!: string | null;

	@ApiPropertyOptional({ description: 'Omit to start immediately', format: 'date-time' })
	@IsOptional()
	@IsISO8601({ strict: true })
	@Matches(timestamp)
	effectiveAt?: string;

	@ApiPropertyOptional({ format: 'date-time' })
	@IsOptional()
	@IsISO8601({ strict: true })
	@Matches(timestamp)
	expiresAt?: string;

	@ApiPropertyOptional({ description: 'Confirmation from the subscription impact preview' })
	@IsOptional()
	@IsString()
	@Matches(/^[a-f0-9]{64}$/u)
	confirmationToken?: string;
}

export class SubscriptionImpactMemberDto {
	@ApiProperty()
	name!: string;

	@ApiProperty({ type: [String] })
	capabilityKeys!: string[];
}

export class SubscriptionImpactDto {
	@ApiProperty()
	endsAtExpiry!: boolean;

	@ApiProperty()
	memberCount!: number;

	@ApiProperty({ type: [String] })
	capabilities!: string[];

	@ApiProperty({ type: [SubscriptionImpactMemberDto] })
	teammates!: SubscriptionImpactMemberDto[];

	@ApiProperty({ type: String, nullable: true })
	confirmationToken!: string | null;
}

export class SubscriptionFeatureDto {
	@ApiProperty()
	key!: string;

	@ApiProperty()
	name!: string;

	@ApiProperty()
	description!: string;
}

export class SubscriptionVersionDto extends SubscriptionDraftDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ format: 'uuid' })
	planId!: string;

	@ApiProperty()
	slug!: string;

	@ApiProperty()
	version!: number;

	@ApiProperty()
	revision!: number;

	@ApiProperty()
	isLatest!: boolean;

	@ApiProperty({ type: String, format: 'date-time', nullable: true })
	publishedAt!: Date | null;
}

export class SubscriptionCatalogDto {
	@ApiProperty({ type: [SubscriptionFeatureDto] })
	features!: SubscriptionFeatureDto[];

	@ApiProperty({ type: [SubscriptionVersionDto] })
	versions!: SubscriptionVersionDto[];

	@ApiProperty()
	hasMore!: boolean;
}

export class SubscriptionAssignmentDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ format: 'uuid' })
	planVersionId!: string;

	@ApiProperty()
	name!: string;

	@ApiProperty()
	version!: number;

	@ApiProperty({ format: 'date-time' })
	effectiveAt!: Date;

	@ApiProperty({ type: String, format: 'date-time', nullable: true })
	expiresAt!: Date | null;

	@ApiProperty({ type: [String] })
	featureKeys!: string[];
}

export class SubscriptionAuditDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ format: 'uuid' })
	assignmentId!: string;

	@ApiProperty({ format: 'uuid' })
	actorPlatformStaffId!: string;

	@ApiProperty()
	action!: string;

	@ApiProperty({ format: 'date-time' })
	createdAt!: Date;
}

export class SubscriptionHistoryDto {
	@ApiProperty({ type: SubscriptionAssignmentDto, nullable: true })
	current!: SubscriptionAssignmentDto | null;

	@ApiProperty({ type: SubscriptionAssignmentDto, nullable: true })
	scheduled!: SubscriptionAssignmentDto | null;

	@ApiProperty({ type: String, format: 'uuid', nullable: true })
	latestAssignmentId!: string | null;

	@ApiProperty({ type: [SubscriptionAssignmentDto] })
	history!: SubscriptionAssignmentDto[];

	@ApiProperty({ type: [SubscriptionAuditDto] })
	audit!: SubscriptionAuditDto[];

	@ApiProperty()
	hasMore!: boolean;
}
