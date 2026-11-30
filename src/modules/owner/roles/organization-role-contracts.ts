import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import {
	ArrayMaxSize,
	ArrayUnique,
	IsArray,
	IsBoolean,
	IsInt,
	IsOptional,
	IsString,
	IsUUID,
	Length,
	Matches,
	Max,
	Min,
} from 'class-validator';

export class RolePermissionsDto {
	@ApiProperty({ type: [String], maxItems: 32 })
	@IsArray()
	@ArrayMaxSize(32)
	@ArrayUnique()
	@IsString({ each: true })
	@Matches(/^organization\.[a-z.]{1,70}$/u, { each: true })
	permissionKeys!: string[];
}

export class CreateOrganizationRoleDto extends PartialType(RolePermissionsDto, {
	skipNullProperties: false,
}) {
	@ApiProperty({ maxLength: 63, example: 'custom.team-lead' })
	@IsString()
	@Length(1, 63)
	@Matches(/^custom\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)
	key!: string;

	@ApiProperty({ minLength: 1, maxLength: 120 })
	@IsString()
	@Length(1, 120)
	name!: string;

	@ApiPropertyOptional({ maxLength: 500 })
	@IsOptional()
	@IsString()
	@Length(1, 500)
	description?: string;
}

export class RoleVersionDto {
	@ApiProperty({ minimum: 1 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedVersion!: number;
}

export class UpdateOrganizationRoleDto extends RoleVersionDto {
	@ApiProperty({ minLength: 1, maxLength: 120 })
	@IsString()
	@Length(1, 120)
	name!: string;

	@ApiPropertyOptional({ type: String, maxLength: 500, nullable: true })
	@IsOptional()
	@IsString()
	@Length(1, 500)
	description?: string | null;
}

export class UpdateRolePermissionsDto extends RolePermissionsDto {
	@ApiProperty({ minimum: 1 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedVersion!: number;
}

export class RoleAssignmentDto {
	@ApiProperty({ format: 'uuid' })
	@IsUUID()
	membershipId!: string;

	@ApiProperty({ minimum: 1 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedMembershipVersion!: number;

	@ApiProperty({ minimum: 1 })
	@IsInt()
	@Min(1)
	@Max(2_147_483_646)
	expectedRoleVersion!: number;

	@ApiProperty()
	@IsBoolean()
	assign!: boolean;
}

export class RoleWorkspaceQuery {
	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	rolesAfter?: string;

	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	membersAfter?: string;

	@ApiPropertyOptional({ format: 'uuid' })
	@IsOptional()
	@IsUUID()
	roleId?: string;
}

export class OrganizationRoleDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty()
	name!: string;

	@ApiProperty({ type: String, nullable: true })
	description!: string | null;

	@ApiProperty()
	isSystem!: boolean;

	@ApiProperty()
	isActive!: boolean;

	@ApiProperty()
	version!: number;

	@ApiProperty()
	editable!: boolean;

	@ApiProperty()
	assignable!: boolean;

	@ApiProperty({ type: [String] })
	permissionKeys!: string[];
}

export class RoleMemberDto {
	@ApiProperty({ format: 'uuid' })
	id!: string;

	@ApiProperty()
	name!: string;

	@ApiProperty()
	version!: number;

	@ApiProperty()
	assigned!: boolean;
}

export class RoleWorkspaceDto {
	@ApiProperty({ type: [OrganizationRoleDto] })
	roles!: OrganizationRoleDto[];

	@ApiProperty({ type: [RoleMemberDto] })
	members!: RoleMemberDto[];

	@ApiProperty({ type: OrganizationRoleDto, nullable: true })
	selectedRole!: OrganizationRoleDto | null;

	@ApiProperty({ type: String, nullable: true })
	rolesNext!: string | null;

	@ApiProperty({ type: String, nullable: true })
	membersNext!: string | null;

	@ApiProperty({ type: [String] })
	delegableKeys!: string[];

	@ApiProperty({ description: 'Whether the member has the role creation permission' })
	canCreate!: boolean;

	@ApiProperty()
	writesEnabled!: boolean;
}
