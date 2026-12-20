import { readFileSync } from 'node:fs';
import { parseArgs, parseEnv } from 'node:util';

import { loadNeonEnvironment, NeonEnvironmentError } from '../../db/scripts/neon-environment.mjs';
import { generateInventoryDemo } from './inventory-demo-data.mjs';

class ImportConfigurationError extends Error {}

try {
	const { values } = parseArgs({
		options: {
			apply: { type: 'boolean' },
			sample: { type: 'boolean' },
			origin: { type: 'string' },
		},
	});
	if (!values.apply) {
		throw new ImportConfigurationError('Pass --apply to write to Akiba Inventory Demo.');
	}
	const database = loadNeonEnvironment('development');
	const apiFile = parseEnv(readFileSync(new URL('../.env.local', import.meta.url), 'utf8'));
	const approved = new URL(database.databaseUrl);
	const configured = new URL(apiFile.DATABASE_URL ?? 'invalid:');
	if (
		apiFile.NODE_ENV !== 'development' ||
		configured.hostname.toLowerCase() !== approved.hostname.toLowerCase() ||
		configured.pathname !== approved.pathname ||
		configured.username !== approved.username
	) {
		throw new ImportConfigurationError(
			'The API .env.local must select the approved development database.',
		);
	}
	process.env.NODE_ENV = 'development';
	process.env.DATABASE_URL = database.databaseUrl;
	delete process.env.DIRECT_DATABASE_URL;
	const runtime = new URL('../dist/cli/inventory-demo-import.js', import.meta.url);
	/** @type {unknown} */
	const entrypoint = await import(runtime.href);
	if (
		typeof entrypoint !== 'object' ||
		entrypoint === null ||
		!('runInventoryDemoImport' in entrypoint) ||
		typeof entrypoint.runInventoryDemoImport !== 'function'
	) {
		throw new ImportConfigurationError('Rebuild the API before running the inventory demo import.');
	}
	const runInventoryDemoImport =
		/** @type {typeof import('../src/cli/inventory-demo-import.js').runInventoryDemoImport} */ (
			entrypoint.runInventoryDemoImport
		);
	const dataset = generateInventoryDemo('2026-12-03');
	await runInventoryDemoImport(dataset, values.sample ? 5 : dataset.products.length, values.origin);
} catch (error) {
	const message =
		error instanceof ImportConfigurationError || error instanceof NeonEnvironmentError
			? error.message
			: 'Check the local arguments, the reviewed database checkout, and the compiled API.';
	process.stderr.write(`${message}\n`);
	process.exitCode = 1;
}
