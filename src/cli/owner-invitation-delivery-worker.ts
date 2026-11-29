import 'reflect-metadata';

import { setTimeout as delay } from 'node:timers/promises';

import { HttpException, type LoggerService } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '@nexcoderw/akiba-db';

import {
	databaseErrorCode,
	databaseFailureKind,
	databaseSqlState,
} from '../common/errors/database-error-code.js';
import { OwnerInvitationDeliveryWorkerModule } from '../modules/platform/owner-onboarding/owner-invitation-delivery-worker.module.js';
import { OwnerInvitationDeliveryGate } from '../modules/platform/owner-onboarding/owner-invitation-delivery.policy.js';
import { OwnerInvitationDeliveryWorkerService } from '../modules/platform/owner-onboarding/owner-invitation-delivery-worker.service.js';

const safeCodes = new Set([
	'OWNER_INVITATION_WORKER_OPERATION_FAILED',
	'OWNER_INVITATION_DELIVERY_UNCERTAIN',
]);
const workerPhases = new Set([
	'argument_validation',
	'application_bootstrap',
	'database_preflight',
	'queue_inspection',
	'delivery_loop',
	'application_shutdown',
]);

/** Nest bootstrap exceptions can include driver details; log only reviewed worker metadata. */
function operationalEvent(value: unknown): boolean {
	if (
		typeof value !== 'object' ||
		value === null ||
		!('code' in value) ||
		typeof value.code !== 'string' ||
		!safeCodes.has(value.code)
	)
		return false;
	const event: Record<string, string> = { code: value.code };
	for (const name of ['workerId', 'deliveryId', 'organizationId']) {
		if (name in value) {
			const property: unknown = Reflect.get(value, name);
			if (typeof property === 'string' && /^[A-Za-z0-9._:-]{1,120}$/u.test(property))
				event[name] = property;
		}
	}
	if ('phase' in value) {
		const phase: unknown = Reflect.get(value, 'phase');
		if (typeof phase === 'string' && workerPhases.has(phase)) event.phase = phase;
	}
	process.stderr.write(`${JSON.stringify(event)}\n`);
	return true;
}

const operationalLogger: LoggerService = {
	log(value: unknown): void {
		operationalEvent(value);
	},
	warn(value: unknown): void {
		operationalEvent(value);
	},
	error(value: unknown): void {
		if (!operationalEvent(value))
			process.stderr.write('{"code":"OWNER_INVITATION_WORKER_RUNTIME_ERROR"}\n');
	},
};

let phase = 'argument_validation';

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	const checkOnly = args.length === 1 && args[0] === '--check';
	if (args.length > 0 && !checkOnly) throw new Error('Unsupported worker arguments.');
	const workerId = checkOnly ? 'queue-check' : process.env.OWNER_INVITATION_WORKER_ID;
	if (workerId === undefined || !/^[A-Za-z0-9._:-]{1,120}$/u.test(workerId)) {
		throw new Error('Missing stable worker identity.');
	}
	phase = 'application_bootstrap';
	const application = await NestFactory.createApplicationContext(
		OwnerInvitationDeliveryWorkerModule,
		{ logger: operationalLogger, abortOnError: false },
	);
	const shutdown = new AbortController();
	const stop = (): void => {
		shutdown.abort();
	};
	process.once('SIGINT', stop);
	process.once('SIGTERM', stop);
	let failurePhase: string | undefined;
	let shutdownError: unknown;
	try {
		const gate = application.get(OwnerInvitationDeliveryGate);
		phase = 'database_preflight';
		await gate.assertDatabase();
		if (checkOnly) {
			phase = 'queue_inspection';
			const prisma = application.get(PrismaService);
			const queue = await prisma.$queryRaw<
				{ status: string; total: string; expiredQueued: string }[]
			>`
				SELECT status::text AS status, count(*)::text AS total,
					count(*) FILTER (WHERE status = 'queued' AND token_expires_at <= now())::text
						AS "expiredQueued"
				FROM public.organization_owner_invitation_deliveries
				GROUP BY status ORDER BY status
			`;
			process.stdout.write(
				`${JSON.stringify({ code: 'OWNER_INVITATION_QUEUE_CHECKED', queue })}\n`,
			);
		} else {
			const worker = application.get(OwnerInvitationDeliveryWorkerService);
			phase = 'delivery_loop';
			while (!shutdown.signal.aborted) {
				await worker.runOnce(workerId);
				try {
					await delay(1000, undefined, { signal: shutdown.signal });
				} catch (error: unknown) {
					if (error instanceof Error && error.name === 'AbortError') continue;
					throw new Error('Worker scheduling failed.', { cause: error });
				}
			}
		}
	} catch (error: unknown) {
		failurePhase = phase;
		throw error;
	} finally {
		// Finish the bounded current batch; never return in-flight submissions to QUEUED.
		phase = 'application_shutdown';
		process.removeListener('SIGINT', stop);
		process.removeListener('SIGTERM', stop);
		try {
			await application.close();
		} catch (error: unknown) {
			shutdownError = error;
		}
		if (failurePhase !== undefined) phase = failurePhase;
	}
	if (shutdownError !== undefined && failurePhase === undefined) {
		throw new Error('Worker application shutdown failed.', { cause: shutdownError });
	}
}

void main().catch((error: unknown) => {
	const cause = error instanceof HttpException ? error.cause : error;
	const safeguardsNotReady =
		phase === 'database_preflight' && error instanceof HttpException && cause === undefined;
	process.stderr.write(
		`${JSON.stringify({
			code: 'OWNER_INVITATION_WORKER_STOPPED',
			phase,
			databaseCode: databaseErrorCode(cause),
			sqlState: databaseSqlState(cause),
			databaseFailureKind: safeguardsNotReady ? 'safeguards_not_ready' : databaseFailureKind(cause),
		})}\n`,
	);
	process.exitCode = 1;
});
