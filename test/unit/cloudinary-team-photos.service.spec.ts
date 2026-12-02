import { jest } from '@jest/globals';
import { ConfigService } from '@nestjs/config';

import type { EnvironmentVariables } from '../../src/config/environment.types.js';
import { validateEnvironment } from '../../src/config/environment.validation.js';
import { CloudinaryTeamPhotosService } from '../../src/infrastructure/media/cloudinary-team-photos.service.js';

describe('CloudinaryTeamPhotosService', () => {
	const publicId = 'team-2f5298af-cf42-4e66-8968-a42be74cb34b';
	const fetchMock = jest.fn<typeof fetch>();
	const photos = new CloudinaryTeamPhotosService(
		new ConfigService<EnvironmentVariables, true>(
			validateEnvironment({
				NODE_ENV: 'test',
				CLOUDINARY_CLOUD_NAME: 'fictional-cloud',
				CLOUDINARY_API_KEY: '123456789012345',
				CLOUDINARY_API_SECRET: 'fictional_secret_123',
			}),
		),
	);

	beforeEach(() => {
		fetchMock.mockReset();
		jest.spyOn(globalThis, 'fetch').mockImplementation(fetchMock);
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it('uploads a signed, authenticated square asset to the team folder', async () => {
		fetchMock.mockResolvedValueOnce(
			Response.json({
				public_id: publicId,
				width: 384,
				height: 384,
				format: 'jpg',
				type: 'authenticated',
			}),
		);
		await photos.upload(publicId, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
		expect(fetchMock.mock.calls[0]?.[0]).toMatchObject({
			href: 'https://api.cloudinary.com/v1_1/fictional-cloud/image/upload',
		});
		const body = fetchMock.mock.calls[0]?.[1]?.body;
		if (!(body instanceof FormData)) throw new Error('Expected a signed multipart upload.');
		expect(body.get('asset_folder')).toBe('akiba/team-management');
		expect(body.get('display_name')).toBe(publicId);
		expect(body.get('overwrite')).toBe('false');
		expect(body.get('type')).toBe('authenticated');
		expect(body.get('transformation')).toBe('c_fill,g_center,h_384,w_384');
		expect(body.get('signature')).toMatch(/^[0-9a-f]{64}$/u);
		expect(body.has('api_secret')).toBe(false);
	});

	it('rejects a response that confirms a public rather than authenticated asset', async () => {
		fetchMock.mockResolvedValueOnce(
			Response.json({
				public_id: publicId,
				width: 384,
				height: 384,
				format: 'jpg',
				type: 'upload',
			}),
		);
		await expect(photos.upload(publicId, Buffer.alloc(4))).rejects.toMatchObject({ status: 503 });
	});

	it('accepts a missing asset when retrying deletion', async () => {
		fetchMock.mockResolvedValueOnce(Response.json({ result: 'not found' }));
		await photos.destroy(publicId);
		expect(fetchMock.mock.calls[0]?.[0]).toMatchObject({
			href: 'https://api.cloudinary.com/v1_1/fictional-cloud/image/destroy',
		});
		const body = fetchMock.mock.calls[0]?.[1]?.body;
		if (!(body instanceof FormData)) throw new Error('Expected a signed deletion request.');
		expect(body.get('public_id')).toBe(publicId);
		expect(body.get('type')).toBe('authenticated');
		expect(body.get('invalidate')).toBe('true');
	});
});
