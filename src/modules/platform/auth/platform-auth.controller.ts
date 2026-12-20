import {
	Body,
	Controller,
	Get,
	Header,
	HttpCode,
	HttpStatus,
	Post,
	Req,
	Res,
	UnauthorizedException,
	UseGuards,
} from '@nestjs/common';
import {
	ApiBadRequestResponse,
	ApiCookieAuth,
	ApiHeader,
	ApiForbiddenResponse,
	ApiNoContentResponse,
	ApiOkResponse,
	ApiOperation,
	ApiServiceUnavailableResponse,
	ApiTooManyRequestsResponse,
	ApiUnauthorizedResponse,
	ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';

import { AccessBoundary } from '../../../common/security/route-access.decorator.js';
import { ApiErrorResponseDto } from '../../../common/dto/api-error-response.dto.js';
import { ApiProblemException } from '../../../common/errors/api-problem.exception.js';
import {
	PlatformMfaChallengeResponseDto,
	PlatformMfaVerifiedResponseDto,
	PlatformSessionResponseDto,
	PlatformEmailOtpSentResponseDto,
} from './dto/platform-auth-response.dto.js';
import { PlatformLoginDto } from './dto/platform-login.dto.js';
import { PlatformMfaVerifyDto } from './dto/platform-mfa-verify.dto.js';
import { PlatformPasswordChangeDto } from './dto/platform-password-change.dto.js';
import { PlatformEmailOtpService } from './platform-email-otp.service.js';
import { RequirePlatformCsrf } from './platform-csrf.decorator.js';
import { PLATFORM_AUTH_ERROR, PLATFORM_CSRF_HEADER } from './platform-auth.constants.js';
import { PlatformCookieService } from './platform-cookie.service.js';
import { PlatformLoginService } from './platform-login.service.js';
import { PlatformMfaRejectedException, PlatformMfaService } from './platform-mfa.service.js';
import { PlatformOriginCsrfGuard } from './platform-origin-csrf.guard.js';
import { PlatformPasswordChangeService } from './platform-password-change.service.js';
import type { PlatformRequest } from './platform-request.js';
import { PlatformSessionGuard } from './platform-session.guard.js';
import { PlatformSessionService } from './platform-session.service.js';
import { PlatformTokenService } from './platform-token.service.js';

@ApiTags('Platform authentication')
@Controller('platform/auth')
export class PlatformAuthController {
	constructor(
		private readonly loginService: PlatformLoginService,
		private readonly mfaService: PlatformMfaService,
		private readonly sessionService: PlatformSessionService,
		private readonly cookies: PlatformCookieService,
		private readonly tokens: PlatformTokenService,
		private readonly emailOtp: PlatformEmailOtpService,
		private readonly passwordChange: PlatformPasswordChangeService,
	) {}

	@AccessBoundary('public')
	@Post('login')
	@HttpCode(HttpStatus.OK)
	@Header('Cache-Control', 'no-store')
	@Throttle({ default: { limit: 10, ttl: 60_000 } })
	@UseGuards(PlatformOriginCsrfGuard)
	@ApiOperation({
		summary: 'Start platform administrator authentication',
		description:
			'Validates an eligible administrator password and sets a short-lived, origin-bound HttpOnly MFA challenge cookie. Returns MFA_REQUIRED and no bearer credential. Never creates an authenticated session.',
	})
	@ApiOkResponse({
		description: 'An MFA challenge was created.',
		type: PlatformMfaChallengeResponseDto,
	})
	@ApiBadRequestResponse({ description: 'The request DTO is invalid.', type: ApiErrorResponseDto })
	@ApiUnauthorizedResponse({ description: 'Authentication failed.', type: ApiErrorResponseDto })
	@ApiForbiddenResponse({
		description: 'The administrative Origin is not allowed.',
		type: ApiErrorResponseDto,
	})
	@ApiTooManyRequestsResponse({
		description: 'Authentication attempts are rate limited.',
		type: ApiErrorResponseDto,
	})
	@ApiServiceUnavailableResponse({
		description: 'Login persistence could not be confirmed.',
		type: ApiErrorResponseDto,
	})
	async login(
		@Body() input: PlatformLoginDto,
		@Req() request: PlatformRequest,
		@Res({ passthrough: true }) response: Response,
	): Promise<PlatformMfaChallengeResponseDto> {
		const result = await this.loginService.login(
			input,
			request.ip ?? request.socket.remoteAddress ?? 'unavailable',
			undefined,
			request.requestId,
		);
		this.cookies.setChallenge(response, result.challengeToken, new Date(result.expiresAt));
		this.cookies.setCsrf(response, result.csrfToken, new Date(result.expiresAt));
		return {
			status: result.status,
			nextStep: result.nextStep,
			csrfToken: result.csrfToken,
			expiresAt: result.expiresAt,
			methods: result.methods,
		};
	}

	@AccessBoundary('public')
	@Post('mfa/email')
	@ApiCookieAuth('platform-challenge')
	@ApiHeader({ name: PLATFORM_CSRF_HEADER, required: true, description: 'Current CSRF proof.' })
	@HttpCode(HttpStatus.OK)
	@Header('Cache-Control', 'no-store')
	@Throttle({ default: { limit: 3, ttl: 60_000 } })
	@UseGuards(PlatformOriginCsrfGuard)
	@RequirePlatformCsrf()
	@ApiOperation({
		summary: 'Send an email verification code',
		description:
			'Requires the HttpOnly pending-challenge cookie and CSRF proof. No request body is needed. Opt-in fallback delivered only to the verified account mailbox; never accepts a recipient or bearer challenge. Three sends per challenge, sixty-second cooldown across challenges for the account, expiry at most five minutes. No session is issued.',
	})
	@ApiOkResponse({ type: PlatformEmailOtpSentResponseDto })
	@ApiBadRequestResponse({ type: ApiErrorResponseDto, description: 'Invalid challenge input.' })
	@ApiUnauthorizedResponse({
		type: ApiErrorResponseDto,
		description: 'Challenge is invalid or email verification is disabled.',
	})
	@ApiForbiddenResponse({
		type: ApiErrorResponseDto,
		description: 'Origin or CSRF proof is invalid.',
	})
	@ApiTooManyRequestsResponse({
		type: ApiErrorResponseDto,
		description: 'Send cooldown or request quota reached.',
	})
	@ApiServiceUnavailableResponse({
		type: ApiErrorResponseDto,
		description: 'Delivery could not be confirmed.',
	})
	sendEmailOtp(
		@Body() input: unknown,
		@Req() request: PlatformRequest,
	): Promise<PlatformEmailOtpSentResponseDto> {
		if (
			input !== undefined &&
			(typeof input !== 'object' ||
				input === null ||
				Array.isArray(input) ||
				Object.keys(input).length !== 0)
		)
			throw new ApiProblemException('VALIDATION_FAILED');
		return this.emailOtp.send(this.requireChallenge(request));
	}

	@AccessBoundary('public')
	@Post('mfa/verify')
	@ApiCookieAuth('platform-challenge')
	@ApiHeader({ name: PLATFORM_CSRF_HEADER, required: true, description: 'Current CSRF proof.' })
	@HttpCode(HttpStatus.OK)
	@Header('Cache-Control', 'no-store')
	@Throttle({ default: { limit: 10, ttl: 60_000 } })
	@UseGuards(PlatformOriginCsrfGuard)
	@RequirePlatformCsrf()
	@ApiOperation({
		summary: 'Complete platform administrator MFA',
		description:
			'Uses only the HttpOnly pending-challenge cookie and exactly one MFA proof. Active TOTP issues a full platform session. Recovery codes issue a five-minute repair-only session; opt-in email OTP never grants platform or MFA-management authority. Atomically consumes the challenge and rotates CSRF. Never accepts a challenge token in JSON.',
	})
	@ApiOkResponse({
		description:
			'Authenticated TOTP, restricted recovery, or mailbox verification. Only authenticated TOTP permits workspace navigation.',
		type: PlatformMfaVerifiedResponseDto,
	})
	@ApiBadRequestResponse({ description: 'The request DTO is invalid.', type: ApiErrorResponseDto })
	@ApiUnauthorizedResponse({
		description: 'The challenge or MFA factor is invalid.',
		type: ApiErrorResponseDto,
	})
	@ApiForbiddenResponse({
		description: 'Origin or CSRF validation failed.',
		type: ApiErrorResponseDto,
	})
	@ApiTooManyRequestsResponse({
		description: 'The caller exceeded the request limit.',
		type: ApiErrorResponseDto,
	})
	@ApiServiceUnavailableResponse({
		description: 'MFA persistence could not be confirmed.',
		type: ApiErrorResponseDto,
	})
	async verifyMfa(
		@Body() input: PlatformMfaVerifyDto,
		@Req() request: PlatformRequest,
		@Res({ passthrough: true }) response: Response,
	): Promise<PlatformMfaVerifiedResponseDto> {
		let result: Awaited<ReturnType<PlatformMfaService['verify']>>;
		try {
			result = await this.mfaService.verify(
				{
					method: input.method,
					emailOtpCode: input.emailOtpCode,
					totpCode: input.totpCode,
					recoveryCode: input.recoveryCode,
					challengeToken: this.requireChallenge(request),
				},
				undefined,
				request.requestId,
			);
		} catch (error: unknown) {
			if (error instanceof PlatformMfaRejectedException && error.terminal)
				this.cookies.clearChallenge(response);
			throw error;
		}
		const csrfToken = this.tokens.createToken();
		this.cookies.clearChallenge(response);
		this.cookies.setSession(response, result.sessionToken, result.expiresAtDate);
		this.cookies.setCsrf(response, csrfToken, result.expiresAtDate);
		return { status: result.status, expiresAt: result.expiresAt, csrfToken };
	}

	@AccessBoundary('platform-session')
	@Get(['me', 'session'])
	@Header('Cache-Control', 'no-store')
	@UseGuards(PlatformOriginCsrfGuard, PlatformSessionGuard)
	@ApiCookieAuth('platform-session')
	@ApiOperation({
		summary: 'Read the current platform administrator session',
		description:
			'Revalidates expiry, idle timeout, password state, administrator eligibility, and current database permissions.',
	})
	@ApiOkResponse({
		description: 'Current safe session information.',
		type: PlatformSessionResponseDto,
	})
	@ApiUnauthorizedResponse({
		description: 'The session is missing, invalid, or expired.',
		type: ApiErrorResponseDto,
	})
	@ApiForbiddenResponse({
		description: 'The administrative Origin is not allowed.',
		type: ApiErrorResponseDto,
	})
	@ApiTooManyRequestsResponse({
		description: 'The caller exceeded the request limit.',
		type: ApiErrorResponseDto,
	})
	getSession(@Req() request: PlatformRequest): PlatformSessionResponseDto {
		const principal = request.platformPrincipal;
		if (principal === undefined) {
			throw new UnauthorizedException(PLATFORM_AUTH_ERROR.invalidSession);
		}
		return {
			authenticated: true,
			mfaVerified: true,
			userId: principal.userId,
			displayName: principal.displayName,
			email: principal.email,
			platformStaffId: principal.platformStaffId,
			expiresAt: principal.expiresAt.toISOString(),
			roles: [...principal.roles],
			permissions: [...principal.permissions],
		};
	}

	@AccessBoundary('platform-session')
	@Post('password/change')
	@HttpCode(HttpStatus.NO_CONTENT)
	@Header('Cache-Control', 'no-store')
	@Throttle({ default: { limit: 5, ttl: 60_000 } })
	@UseGuards(PlatformOriginCsrfGuard, PlatformSessionGuard)
	@RequirePlatformCsrf()
	@ApiCookieAuth('platform-session')
	@ApiHeader({ name: PLATFORM_CSRF_HEADER, required: true, description: 'Current CSRF proof.' })
	@ApiOperation({
		summary: 'Change the signed-in administrator’s password',
		description:
			'Requires the current password, matching new password and confirmation, and a fresh authenticator code. The password belongs to the signed-in identity. Success revokes its sessions and clears the platform authentication cookies.',
	})
	@ApiNoContentResponse({ description: 'Password changed. Sign in with the new password.' })
	@ApiBadRequestResponse({
		description: 'The request is malformed or the new password fails policy.',
		type: ApiErrorResponseDto,
	})
	@ApiUnauthorizedResponse({
		description: 'The session is no longer valid.',
		type: ApiErrorResponseDto,
	})
	@ApiForbiddenResponse({
		description: 'Origin, CSRF or current password and authenticator verification failed.',
		type: ApiErrorResponseDto,
	})
	@ApiTooManyRequestsResponse({ description: 'Too many attempts.', type: ApiErrorResponseDto })
	@ApiServiceUnavailableResponse({
		description: 'Password verification or persistence is unavailable.',
		type: ApiErrorResponseDto,
	})
	async changePassword(
		@Body() input: PlatformPasswordChangeDto,
		@Req() request: PlatformRequest,
		@Res({ passthrough: true }) response: Response,
	): Promise<void> {
		const principal = request.platformPrincipal;
		if (!principal) throw new ApiProblemException('UNAUTHENTICATED');
		await this.passwordChange.change(principal, input, request.requestId);
		this.cookies.clearSession(response);
	}

	@AccessBoundary('public')
	@Post('logout')
	@ApiHeader({ name: PLATFORM_CSRF_HEADER, required: true, description: 'Current CSRF proof.' })
	@HttpCode(HttpStatus.NO_CONTENT)
	@Header('Cache-Control', 'no-store')
	@UseGuards(PlatformOriginCsrfGuard)
	@RequirePlatformCsrf()
	@ApiCookieAuth('platform-session')
	@ApiOperation({
		summary: 'End the current platform administrator session',
		description:
			'Revokes the presented platform session and any pending challenge, then clears session, challenge and CSRF cookies. Requires trusted Origin and CSRF. Repeated revocation is safe.',
	})
	@ApiNoContentResponse({ description: 'The presented session is revoked or was already absent.' })
	@ApiServiceUnavailableResponse({
		description: 'Revocation or its required audit could not be confirmed. Retry logout.',
		type: ApiErrorResponseDto,
	})
	@ApiForbiddenResponse({
		description: 'Origin or CSRF validation failed.',
		type: ApiErrorResponseDto,
	})
	@ApiTooManyRequestsResponse({
		description: 'The caller exceeded the request limit.',
		type: ApiErrorResponseDto,
	})
	async logout(
		@Req() request: PlatformRequest,
		@Res({ passthrough: true }) response: Response,
	): Promise<void> {
		await this.sessionService.revoke(
			this.cookies.readSession(request),
			undefined,
			request.requestId,
		);
		await this.mfaService.revokeChallenge(
			this.cookies.readChallenge(request),
			undefined,
			request.requestId,
		);
		this.cookies.clearSession(response);
	}

	private requireChallenge(request: PlatformRequest): string {
		const token = this.cookies.readChallenge(request);
		if (token === undefined) throw new UnauthorizedException(PLATFORM_AUTH_ERROR.invalidChallenge);
		return token;
	}
}
