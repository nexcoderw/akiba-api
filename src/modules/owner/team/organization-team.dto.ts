import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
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

import { IsEmailIdentity } from '../../../common/identity/email-identity.js';

const membershipStatuses = ['ACTIVE', 'SUSPENDED', 'REVOKED'] as const;

export class TeamPageQuery {
	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	after?: string;
}

class TeamContactDetailsDto {
	@ApiProperty({ maxLength: 160 })
	@IsString()
	@Length(1, 160)
	displayName!: string;

	@ApiPropertyOptional({ description: 'International phone number, including + and country code.' })
	@IsOptional()
	@IsString()
	@Matches(/^[+][1-9][0-9]{6,14}$/u)
	phoneNumber?: string;
}

export class CreateTeamEmployeeDto extends TeamContactDetailsDto {
	@ApiProperty({ format: 'email', maxLength: 254 })
	@IsEmailIdentity()
	@Length(3, 254)
	email!: string;
}

export class UpdateTeamEmployeeDto extends TeamContactDetailsDto {
	@ApiProperty({ minimum: 1, maximum: 2_147_483_646 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedVersion!: number;
}

export class InviteTeammateDto extends CreateTeamEmployeeDto {
	@ApiProperty({ format: 'uuid' })
	@IsUUID()
	roleId!: string;

	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	employeeId?: string;
}

export class AcceptTeamInvitationDto {
	@ApiProperty({ writeOnly: true, minLength: 43, maxLength: 43 })
	@IsString()
	@Matches(/^[A-Za-z0-9_-]{43}$/u)
	invitationCode!: string;

	@ApiProperty({ writeOnly: true, minLength: 8, maxLength: 4096 })
	@IsString()
	@Length(8, 4096)
	password!: string;
}

export class ChangeTeamMembershipDto {
	@ApiProperty({ enum: membershipStatuses })
	@IsIn(membershipStatuses)
	status!: (typeof membershipStatuses)[number];

	@ApiProperty({ minimum: 1, maximum: 2_147_483_646 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedVersion!: number;
}

export class UpdateTeamProfileDto {
	@ApiProperty({ pattern: '^[1-9][0-9]{0,9}$' })
	@IsString()
	@Matches(/^[1-9][0-9]{0,9}$/u)
	expectedVersion!: string;

	@ApiPropertyOptional({ maxLength: 160 })
	@IsOptional()
	@IsString()
	@Length(1, 160)
	displayName?: string;

	@ApiProperty({ description: 'International phone number, or an empty string to clear it.' })
	@IsString()
	@Matches(/^(?:[+][1-9][0-9]{6,14})?$/u)
	phoneNumber!: string;

	@ApiPropertyOptional({ enum: ['true', 'false'] })
	@IsOptional()
	@IsIn(['true', 'false'])
	removePhoto?: 'true' | 'false';
}

export class TeamMemberDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty()
	email!: string;

	@ApiProperty()
	displayName!: string;

	@ApiProperty({ enum: ['PENDING', 'DIRECTORY_ONLY', ...membershipStatuses] })
	status!: 'PENDING' | 'DIRECTORY_ONLY' | (typeof membershipStatuses)[number];

	@ApiProperty()
	version!: number;

	@ApiProperty()
	isOwner!: boolean;

	@ApiProperty({ type: String, nullable: true })
	phoneNumber!: string | null;

	@ApiProperty()
	hasPhoto!: boolean;
}

export class TeamMembersDto {
	@ApiProperty({ type: [TeamMemberDto] })
	items!: TeamMemberDto[];

	@ApiProperty({ type: String, nullable: true })
	next!: string | null;
}

export class TeamInvitationDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty({ format: 'uuid' })
	roleId!: string;

	@ApiProperty()
	email!: string;

	@ApiProperty()
	displayName!: string;

	@ApiProperty({
		enum: ['queued', 'sent', 'delivery_unconfirmed', 'accepted', 'revoked', 'expired'],
	})
	status!: 'queued' | 'sent' | 'delivery_unconfirmed' | 'accepted' | 'revoked' | 'expired';

	@ApiProperty({ type: String, format: 'date-time' })
	createdAt!: Date;

	@ApiProperty({ type: String, format: 'date-time' })
	expiresAt!: Date;

	@ApiProperty({ type: String, format: 'date-time', nullable: true })
	acceptedAt!: Date | null;

	@ApiProperty({ type: String, format: 'date-time', nullable: true })
	revokedAt!: Date | null;
}

export class TeamInvitationsDto {
	@ApiProperty({ type: [TeamInvitationDto] })
	items!: TeamInvitationDto[];

	@ApiProperty({ type: String, nullable: true })
	next!: string | null;
}
