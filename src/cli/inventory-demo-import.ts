import 'reflect-metadata';

import { stdin } from 'node:process';

import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '@nexcoderw/akiba-db';

import { databaseErrorCode, databaseSqlState } from '../common/errors/database-error-code.js';
import type { EnvironmentVariables } from '../config/environment.types.js';
import {
	isOrganizationPortalOrigin,
	organizationSlugFromPortalOrigin,
} from '../config/organization-portal-origin.js';
import {
	InventorySchemaMissingError,
	verifyInventorySchema,
} from '../infrastructure/database/inventory-schema.js';
import {
	INVENTORY_DEMO_SLUG,
	InventoryDemoAccessError,
} from '../modules/owner/inventory/inventory-demo-history.js';
import {
	InventoryDemoImportError,
	InventoryDemoImportService,
	type InventoryDemoDataset,
} from '../modules/owner/inventory/inventory-demo-import.service.js';
import { TenantAuthorizationService } from '../modules/owner/tenant/tenant-authorization.service.js';

async function readOwnerCookie(): Promise<string> {
	if (stdin.isTTY) throw new InventoryDemoImportError('Pipe the demo owner cookie through stdin.');
	stdin.setEncoding('utf8');
	let value = '';
	for await (const chunk of stdin) {
		if (typeof chunk !== 'string' || value.length + chunk.length > 128) {
			throw new InventoryDemoImportError('The demo owner cookie has an invalid format.');
		}
		value += chunk;
	}
	const cookie = value.trim();
	if (!/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/u.test(cookie)) {
		throw new InventoryDemoImportError('Provide the value of the demo owner session cookie.');
	}
	return cookie;
}

/** Called only by the local launcher after it verifies the approved development connection. */
export async function runInventoryDemoImport(
	dataset: InventoryDemoDataset,
	limit: number,
	originOverride?: string,
): Promise<void> {
	try {
		if (process.env.NODE_ENV !== 'development') {
			throw new InventoryDemoImportError('The demo import requires the development environment.');
		}
		const cookie = await readOwnerCookie();
		const { InventoryDemoImportModule } =
			await import('../modules/owner/inventory/inventory-demo-import.module.js');
		const application = await NestFactory.createApplicationContext(InventoryDemoImportModule, {
			logger: false,
			abortOnError: false,
		});
		try {
			const config = application.get(ConfigService<EnvironmentVariables, true>);
			const policy = {
				fixedOrigin: config.get('ORGANIZATION_PORTAL_ORIGIN', { infer: true }),
				baseDomain: config.get('ORGANIZATION_PORTAL_BASE_DOMAIN', { infer: true }),
			};
			const origin = originOverride ?? policy.fixedOrigin;
			if (
				origin === null ||
				!config.get('CORS_ORIGINS', { infer: true }).includes(origin) ||
				!isOrganizationPortalOrigin(origin, policy) ||
				(policy.baseDomain !== null &&
					organizationSlugFromPortalOrigin(origin, policy) !== INVENTORY_DEMO_SLUG)
			) {
				throw new InventoryDemoImportError(
					'Provide the approved origin for the demo organization.',
				);
			}
			await verifyInventorySchema(application.get(PrismaService));
			const context = await application
				.get(TenantAuthorizationService)
				.establishDemoImport(cookie, origin);
			const result = await application.get(InventoryDemoImportService).run(context, dataset, limit);
			process.stdout.write(`${JSON.stringify(result)}\n`);
		} finally {
			await application.close();
		}
	} catch (error: unknown) {
		const cause = error instanceof InventoryDemoImportError ? error.cause : error;
		const status = cause instanceof HttpException ? cause.getStatus() : undefined;
		let message =
			'Check the development configuration and sign in as the active demo organization owner.';
		if (error instanceof InventoryDemoImportError || error instanceof InventorySchemaMissingError) {
			message = error.message;
		} else if (error instanceof InventoryDemoAccessError) {
			message = error.operatorHint;
		} else if (status === 401) {
			message =
				'Sign in again and use a fresh owner session cookie from the configured portal origin.';
		}
		const diagnostics = {
			code: 'INVENTORY_DEMO_IMPORT_FAILED',
			message,
			status,
			databaseCode: databaseErrorCode(cause),
			sqlState: databaseSqlState(cause),
		};
		process.stderr.write(`${JSON.stringify(diagnostics)}\n`);
		process.exitCode = 1;
	}
}
