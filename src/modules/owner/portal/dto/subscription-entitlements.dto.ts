import { ApiProperty } from '@nestjs/swagger';

export class SubscriptionEntitlementsDto {
	@ApiProperty({ type: [String] })
	featureKeys!: string[];
}
