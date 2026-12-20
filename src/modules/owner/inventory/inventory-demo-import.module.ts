import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';

import { validateEnvironment } from '../../../config/environment.validation.js';
import { DatabaseIntegrationModule } from '../../../infrastructure/database/database-integration.module.js';
import { OwnerPortalModule } from '../portal/owner-portal.module.js';
import { TenantSecurityModule } from '../tenant/tenant-security.module.js';
import { InventoryDemoImportService } from './inventory-demo-import.service.js';

/** Only the developer CLI loads this context. It does not listen for HTTP requests. */
@Module({
	imports: [
		ConfigModule.forRoot({
			envFilePath: '.env.local',
			isGlobal: true,
			cache: true,
			validate: validateEnvironment,
		}),
		DatabaseIntegrationModule,
		OwnerPortalModule,
		TenantSecurityModule,
	],
	providers: [InventoryDemoImportService],
})
export class InventoryDemoImportModule {}
