/** Allow only Prisma's machine-code shape; never include messages, SQL or provider metadata. */
export function databaseErrorCode(error: unknown): string | undefined {
	if (!isRecord(error)) return undefined;
	const code = error.name === 'PrismaClientInitializationError' ? error.errorCode : error.code;
	return typeof code === 'string' && /^P\d{4}$/u.test(code) ? code : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Classify Prisma transaction failures without returning the underlying private message. */
export function databaseTransactionFailure(error: unknown): string | undefined {
	if (databaseErrorCode(error) !== 'P2028' || !isRecord(error)) {
		return undefined;
	}
	// Prisma's JS engine places transaction text in message; engine variants may use meta.error.
	const details = [isRecord(error.meta) ? error.meta.error : undefined, error.message];
	for (const detail of details) {
		if (typeof detail !== 'string') continue;
		if (detail.includes('Unable to start a transaction in the given time.')) {
			return 'start_timeout';
		}
		if (
			/A (?:query|commit|rollback) cannot be executed on an expired transaction\./u.test(detail)
		) {
			return 'execution_timeout';
		}
		if (detail.includes('Transaction already closed:')) return 'already_closed';
		if (detail.includes('Transaction not found.')) return 'not_found';
	}
	return 'unknown';
}

/** Extract only PostgreSQL's bounded SQLSTATE; never parse or log rendered provider messages. */
export function databaseSqlState(error: unknown): string | undefined {
	if (!isRecord(error)) return undefined;
	const adapter = isRecord(error.meta) ? error.meta.driverAdapterError : undefined;
	const adapterCause = isRecord(adapter)
		? adapter.cause
		: error.name === 'DriverAdapterError'
			? error.cause
			: undefined;
	const code = isRecord(adapterCause)
		? adapterCause.originalCode
		: typeof error.severity === 'string'
			? error.code
			: undefined;
	return typeof code === 'string' && code.length === 5 && /^[0-9A-Z]{5}$/u.test(code)
		? code
		: undefined;
}

export function databaseFailureKind(error: unknown): string | undefined {
	if (!isRecord(error)) return undefined;
	// pg and pg-pool report some connection failures without a machine code.
	if (
		error.message === 'timeout exceeded when trying to connect' ||
		error.message === 'Connection terminated due to connection timeout' ||
		error.message === 'Connection terminated unexpectedly'
	) {
		return 'connection';
	}
	switch (error.name) {
		case 'PrismaClientInitializationError':
			return 'client_initialization';
		case 'PrismaClientValidationError':
			return 'query_validation';
		case 'PrismaClientUnknownRequestError':
			return 'unknown_request';
		case 'DriverAdapterError':
			return 'driver_adapter';
	}
	switch (error.code) {
		case 'ENOTFOUND':
		case 'EAI_AGAIN':
			return 'dns';
		case 'ECONNREFUSED':
		case 'ECONNRESET':
		case 'ETIMEDOUT':
			return 'connection';
		case 'ERR_TLS_CERT_ALTNAME_INVALID':
		case 'CERT_HAS_EXPIRED':
		case 'SELF_SIGNED_CERT_IN_CHAIN':
		case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
			return 'tls';
		default:
			return undefined;
	}
}
