import {
	databaseErrorCode,
	databaseFailureKind,
	databaseSqlState,
	databaseTransactionFailure,
} from '../../src/common/errors/database-error-code.js';

describe('safe database diagnostics', () => {
	it.each([
		['Unable to start a transaction in the given time.', 'start_timeout'],
		['A commit cannot be executed on an expired transaction.', 'execution_timeout'],
		['Transaction already closed: A query cannot be executed.', 'already_closed'],
		['Transaction not found. Transaction ID is invalid.', 'not_found'],
	])('classifies installed JS-engine transaction messages', (detail, expected) => {
		const error = Object.assign(new Error(`Transaction API error: ${detail}`), {
			code: 'P2028',
		});
		expect(databaseTransactionFailure(error)).toBe(expected);
		expect(
			databaseTransactionFailure({
				code: 'P2028',
				meta: { error: 'unrecognized' },
				message: error.message,
			}),
		).toBe(expected);
	});
	it.each([
		['Unable to start a transaction in the given time.', 'start_timeout'],
		['A commit cannot be executed on an expired transaction. private details', 'execution_timeout'],
		['Transaction already closed: private details', 'already_closed'],
		['private SQL and credentials', 'unknown'],
	])('classifies transaction failures without exposing details', (detail, expected) => {
		expect(databaseTransactionFailure({ code: 'P2028', meta: { error: detail } })).toBe(expected);
	});
	it('does not classify unrelated or malformed transaction errors', () => {
		expect(
			databaseTransactionFailure({ code: 'P2039', meta: { error: 'private' } }),
		).toBeUndefined();
		expect(databaseTransactionFailure(null)).toBeUndefined();
		expect(databaseTransactionFailure({ code: 'P2028', meta: { error: null } })).toBe('unknown');
	});
	it('exposes only the machine code, never messages or metadata', () => {
		expect(
			databaseErrorCode({ code: 'P2028', message: 'private SQL', meta: { secret: 'private' } }),
		).toBe('P2028');
	});
	it('reads the installed Prisma initialization error shape', () => {
		const error = {
			name: 'PrismaClientInitializationError',
			errorCode: 'P1001',
			message: 'private connection details',
		};
		expect(databaseErrorCode(error)).toBe('P1001');
		expect(databaseFailureKind(error)).toBe('client_initialization');
		expect(databaseErrorCode({ ...error, errorCode: 'private' })).toBeUndefined();
	});
	it.each([
		[{ name: 'PrismaClientValidationError' }, 'query_validation'],
		[{ name: 'PrismaClientUnknownRequestError' }, 'unknown_request'],
		[{ name: 'DriverAdapterError' }, 'driver_adapter'],
		[{ code: 'EAI_AGAIN' }, 'dns'],
		[{ code: 'ECONNRESET' }, 'connection'],
		[new Error('Connection terminated unexpectedly'), 'connection'],
		[{ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }, 'tls'],
		[{ name: 'private', code: 'private' }, undefined],
	])('classifies only recognized database failure shapes: %p', (error, kind) => {
		expect(databaseFailureKind(error)).toBe(kind);
	});
	it('reads SQLSTATE from direct PostgreSQL and driver adapter errors', () => {
		expect(databaseSqlState({ code: '42P01', severity: 'ERROR' })).toBe('42P01');
		const adapterError = { name: 'DriverAdapterError', cause: { originalCode: '42501' } };
		expect(databaseSqlState(adapterError)).toBe('42501');
	});
	it.each([null, undefined, 'P2028', { code: 'private-secret' }, { code: 2028 }, {}])(
		'rejects unsafe diagnostic values: %p',
		(error) => {
			expect(databaseErrorCode(error)).toBeUndefined();
		},
	);
	it.each(['42501', '42P01', '40001', '25P02'])(
		'extracts only adapter SQLSTATE %s from private provider metadata',
		(code) => {
			expect(
				databaseSqlState({
					code: 'P2039',
					meta: {
						driverAdapterError: {
							cause: { originalCode: code, originalMessage: 'private SQL and credentials' },
						},
					},
				}),
			).toBe(code);
		},
	);
	it.each([null, {}, { meta: null }, { meta: { driverAdapterError: null } }])(
		'rejects malformed SQLSTATE containers: %p',
		(error) => {
			expect(databaseSqlState(error)).toBeUndefined();
		},
	);
	it.each(['private-secret', '42501\n', '42501 password', 'p2039', 42501, null])(
		'rejects unsafe SQLSTATE values: %p',
		(originalCode) => {
			expect(
				databaseSqlState({ meta: { driverAdapterError: { cause: { originalCode } } } }),
			).toBeUndefined();
		},
	);
});
