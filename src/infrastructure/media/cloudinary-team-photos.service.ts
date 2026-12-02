import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { ApiProblemException } from '../../common/errors/api-problem.exception.js';
import type { EnvironmentVariables } from '../../config/environment.types.js';

const FOLDER = 'akiba/team-management';
export const MAX_TEAM_PHOTO_BYTES = 256 * 1024;
const IMAGE_ID = /^team-[0-9a-f-]{36}$/u;

async function boundedBody(response: Response, maximum: number): Promise<Buffer> {
	const reader = response.body?.getReader();
	if (!reader) throw new ApiProblemException('SERVICE_UNAVAILABLE');
	const chunks: Uint8Array[] = [];
	let bytes = 0;
	try {
		for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
			bytes += chunk.value.length;
			if (bytes > maximum) throw new ApiProblemException('SERVICE_UNAVAILABLE');
			chunks.push(chunk.value);
		}
	} finally {
		try {
			await reader.cancel();
		} catch {
			// Keep the original read error if the stream has already failed.
		}
		reader.releaseLock();
	}
	return Buffer.concat(chunks);
}

@Injectable()
export class CloudinaryTeamPhotosService {
	constructor(private readonly config: ConfigService<EnvironmentVariables, true>) {}

	isConfigured(): boolean {
		return this.config.get('TEAM_PHOTO_CLOUDINARY', { infer: true }) !== null;
	}

	async upload(publicId: string, jpeg: Buffer): Promise<void> {
		const file = new Blob([Uint8Array.from(jpeg)], { type: 'image/jpeg' });
		const response = await this.request(
			'upload',
			publicId,
			{
				asset_folder: FOLDER,
				allowed_formats: 'jpg',
				display_name: publicId,
				overwrite: 'false',
				transformation: 'c_fill,g_center,h_384,w_384',
			},
			file,
		);
		const info = await this.json(response);
		if (
			typeof info !== 'object' ||
			info === null ||
			!('public_id' in info) ||
			info.public_id !== publicId ||
			!('width' in info) ||
			info.width !== 384 ||
			!('height' in info) ||
			info.height !== 384 ||
			!('format' in info) ||
			info.format !== 'jpg' ||
			!('type' in info) ||
			info.type !== 'authenticated'
		)
			throw new ApiProblemException('SERVICE_UNAVAILABLE');
	}

	async download(publicId: string): Promise<Buffer> {
		const response = await this.request('download', publicId, {
			expires_at: String(Math.floor(Date.now() / 1000) + 60),
			format: 'jpg',
		});
		if (response.headers.get('content-type')?.split(';')[0] !== 'image/jpeg') {
			await response.body?.cancel();
			throw new ApiProblemException('SERVICE_UNAVAILABLE');
		}
		return boundedBody(response, MAX_TEAM_PHOTO_BYTES * 2);
	}

	async destroy(publicId: string): Promise<void> {
		const info = await this.json(await this.request('destroy', publicId, { invalidate: 'true' }));
		if (
			typeof info !== 'object' ||
			info === null ||
			!('result' in info) ||
			(info.result !== 'ok' && info.result !== 'not found')
		)
			throw new ApiProblemException('SERVICE_UNAVAILABLE');
	}

	private async json(response: Response): Promise<unknown> {
		try {
			return JSON.parse((await boundedBody(response, 16_384)).toString('utf8')) as unknown;
		} catch {
			throw new ApiProblemException('SERVICE_UNAVAILABLE');
		}
	}

	private async request(
		operation: 'upload' | 'download' | 'destroy',
		publicId: string,
		fields: Record<string, string>,
		file?: Blob,
	): Promise<Response> {
		const settings = this.config.get('TEAM_PHOTO_CLOUDINARY', { infer: true });
		if (!settings || !IMAGE_ID.test(publicId)) throw new ApiProblemException('SERVICE_UNAVAILABLE');
		const params = {
			...fields,
			public_id: publicId,
			timestamp: String(Math.floor(Date.now() / 1000)),
			type: 'authenticated',
		};
		const signature = createHash('sha256')
			.update(
				Object.entries(params)
					.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
					.map(([key, value]) => `${key}=${value}`)
					.join('&') + settings.apiSecret,
			)
			.digest('hex');
		const body = new FormData();
		for (const [key, value] of Object.entries(params)) body.set(key, value);
		body.set('api_key', settings.apiKey);
		body.set('signature', signature);
		if (file) body.set('file', file, 'photo.jpg');

		try {
			const url = new URL(
				`https://api.cloudinary.com/v1_1/${settings.cloudName}/image/${operation}`,
			);
			const request: RequestInit = { redirect: 'error', signal: AbortSignal.timeout(10_000) };
			if (operation === 'download') {
				url.search = new URLSearchParams({
					...params,
					api_key: settings.apiKey,
					signature,
				}).toString();
			} else {
				request.method = 'POST';
				request.body = body;
			}
			const response = await fetch(url, request);
			if (response.ok) return response;
			await response.body?.cancel();
		} catch {
			// Provider credentials and responses are intentionally kept out of application errors.
		}
		throw new ApiProblemException('SERVICE_UNAVAILABLE');
	}
}
