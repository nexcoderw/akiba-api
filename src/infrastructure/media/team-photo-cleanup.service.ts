import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '@nexcoderw/akiba-db';

import { CloudinaryTeamPhotosService } from './cloudinary-team-photos.service.js';

@Injectable()
export class TeamPhotoCleanupService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(TeamPhotoCleanupService.name);
	private timer?: ReturnType<typeof setInterval>;
	private running?: Promise<void>;

	constructor(
		private readonly prisma: PrismaService,
		private readonly photos: CloudinaryTeamPhotosService,
	) {}

	onModuleInit(): void {
		if (!this.photos.isConfigured() || process.env.NODE_ENV === 'test') return;
		this.timer = setInterval(() => {
			this.running ??= this.drain().finally(() => {
				this.running = undefined;
			});
		}, 15_000);
		this.timer.unref();
	}

	async onModuleDestroy(): Promise<void> {
		clearInterval(this.timer);
		await this.running;
	}

	private async drain(): Promise<void> {
		try {
			const jobs = await this.prisma.$queryRaw<{ publicId: string; attempts: number }[]>`
				WITH candidates AS (
					SELECT public_id FROM public.team_photo_cleanup
					WHERE attempts < 10 AND available_at <= now()
					ORDER BY available_at, public_id LIMIT 5 FOR UPDATE SKIP LOCKED
				)
				UPDATE public.team_photo_cleanup job
				SET attempts = job.attempts + 1,
					available_at = now() + make_interval(secs => LEAST(3600, 120 * power(2, job.attempts))
						+ floor(random() * 30))
				FROM candidates WHERE job.public_id = candidates.public_id
				RETURNING job.public_id AS "publicId", job.attempts
			`;
			for (const job of jobs) {
				try {
					await this.photos.destroy(job.publicId);
					await this.prisma.$executeRaw`
						DELETE FROM public.team_photo_cleanup
						WHERE public_id = ${job.publicId} AND attempts = ${job.attempts}
					`;
				} catch {
					if (job.attempts === 10) this.logger.error('team_photo_cleanup_retry_limit');
				}
			}
		} catch {
			this.logger.warn('team_photo_cleanup_unavailable');
		}
	}
}
