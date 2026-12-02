import { Module } from '@nestjs/common';

import { CloudinaryTeamPhotosService } from '../../../infrastructure/media/cloudinary-team-photos.service.js';
import { TeamPhotoCleanupService } from '../../../infrastructure/media/team-photo-cleanup.service.js';
import { PlatformAuthModule } from '../../platform/auth/platform-auth.module.js';
import { OwnerAuthModule } from '../auth/owner-auth.module.js';
import { TenantSecurityModule } from '../tenant/tenant-security.module.js';
import {
	OrganizationTeamController,
	TeamEnrollmentController,
} from './organization-team.controller.js';
import { OrganizationTeamInvitationsService } from './organization-team-invitations.service.js';
import { OrganizationTeamProfileService } from './organization-team-profile.service.js';
import { OrganizationTeamService } from './organization-team.service.js';

@Module({
	imports: [OwnerAuthModule, PlatformAuthModule, TenantSecurityModule],
	controllers: [OrganizationTeamController, TeamEnrollmentController],
	providers: [
		OrganizationTeamService,
		OrganizationTeamInvitationsService,
		OrganizationTeamProfileService,
		CloudinaryTeamPhotosService,
		TeamPhotoCleanupService,
	],
})
export class OrganizationTeamModule {}
