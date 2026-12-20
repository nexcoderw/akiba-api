import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';

import {
	MAXIMUM_PASSWORD_BYTES,
	MINIMUM_PASSWORD_CHARACTERS,
} from '../../../../common/identity/password-policy.js';

export class PlatformPasswordChangeDto {
	@ApiProperty({ writeOnly: true, minLength: 1, maxLength: MAXIMUM_PASSWORD_BYTES })
	@IsString()
	@MinLength(1)
	@MaxLength(MAXIMUM_PASSWORD_BYTES)
	currentPassword!: string;

	@ApiProperty({
		writeOnly: true,
		minLength: MINIMUM_PASSWORD_CHARACTERS,
		maxLength: MAXIMUM_PASSWORD_BYTES,
		description: 'Subject to the platform password policy after Unicode normalization.',
	})
	@IsString()
	@MinLength(1)
	@MaxLength(MAXIMUM_PASSWORD_BYTES)
	newPassword!: string;

	@ApiProperty({ writeOnly: true, minLength: 1, maxLength: MAXIMUM_PASSWORD_BYTES })
	@IsString()
	@MinLength(1)
	@MaxLength(MAXIMUM_PASSWORD_BYTES)
	confirmPassword!: string;

	@ApiProperty({ writeOnly: true, minLength: 6, maxLength: 6, pattern: '^[0-9]{6}$' })
	@IsString()
	@Length(6, 6)
	@Matches(/^[0-9]{6}$/u)
	totpCode!: string;
}
