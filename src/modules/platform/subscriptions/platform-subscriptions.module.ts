import { Module } from '@nestjs/common';

import { PlatformAuthModule } from '../auth/platform-auth.module.js';
import { PlatformSubscriptionsController } from './platform-subscriptions.controller.js';
import { PlatformSubscriptionsService } from './platform-subscriptions.service.js';

@Module({
	imports: [PlatformAuthModule],
	controllers: [PlatformSubscriptionsController],
	providers: [PlatformSubscriptionsService],
})
export class PlatformSubscriptionsModule {}
