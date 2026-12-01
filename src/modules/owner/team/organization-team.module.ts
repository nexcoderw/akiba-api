import { Module } from '@nestjs/common';

import { PlatformAuthModule } from '../../platform/auth/platform-auth.module.js';
import { OwnerAuthModule } from '../auth/owner-auth.module.js';
import { TenantSecurityModule } from '../tenant/tenant-security.module.js';
import {
	OrganizationTeamController,
	TeamEnrollmentController,
} from './organization-team.controller.js';
import { OrganizationTeamInvitationsService } from './organization-team-invitations.service.js';
import { OrganizationTeamService } from './organization-team.service.js';

@Module({
	imports: [OwnerAuthModule, PlatformAuthModule, TenantSecurityModule],
	controllers: [OrganizationTeamController, TeamEnrollmentController],
	providers: [OrganizationTeamService, OrganizationTeamInvitationsService],
})
export class OrganizationTeamModule {}
