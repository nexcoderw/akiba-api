/** Version-controlled organization capabilities. The matching rows are seeded by akiba-db. */
export const ORGANIZATION_PERMISSION = Object.freeze({
	dashboardRead: 'organization.dashboard.read',
	membersRead: 'organization.members.read',
	membersManage: 'organization.members.manage',
	rolesRead: 'organization.roles.read',
	rolesCreate: 'organization.roles.create',
	rolesUpdate: 'organization.roles.update',
	rolesAssign: 'organization.roles.assign',
	rolesSystem: 'organization.roles.system',
	reportsRead: 'organization.reports.read',
	branchesRead: 'organization.branches.read',
	branchesCreate: 'organization.branches.create',
	branchesArchive: 'organization.branches.archive',
	auditExport: 'organization.audit.export',
	businessAuditRead: 'organization.audit.business.read',
	catalogRead: 'organization.catalog.read',
	catalogManage: 'organization.catalog.manage',
	stockRead: 'organization.stock.read',
	stockManage: 'organization.stock.manage',
} as const);

export type OrganizationPermission =
	(typeof ORGANIZATION_PERMISSION)[keyof typeof ORGANIZATION_PERMISSION];
export const ORGANIZATION_OWNER_ROLE_KEY = 'owner';

export function isProtectedOrganizationOwner(role: {
	readonly key: string;
	readonly isSystem: boolean;
	readonly isActive: boolean;
}): boolean {
	return role.isActive && role.isSystem && role.key === ORGANIZATION_OWNER_ROLE_KEY;
}
export const OWNER_ONLY_ORGANIZATION_PERMISSIONS: ReadonlySet<OrganizationPermission> = new Set([
	ORGANIZATION_PERMISSION.rolesSystem,
]);

export function isOrganizationPermission(value: unknown): value is OrganizationPermission {
	return (
		typeof value === 'string' && Object.values(ORGANIZATION_PERMISSION).some((key) => key === value)
	);
}

/** Custom roles cannot carry owner-only capabilities, even if a mapping is inserted out of band. */
export function effectiveOrganizationPermissions(
	roles: readonly {
		readonly organizationRole: {
			readonly key: string;
			readonly isSystem: boolean;
			readonly isActive: boolean;
			readonly permissions: readonly {
				readonly organizationPermission: { readonly key: string };
			}[];
		};
	}[],
	customRolesEnabled = true,
): ReadonlySet<OrganizationPermission> {
	const effective = new Set<OrganizationPermission>();
	for (const { organizationRole: role } of roles) {
		if (!role.isActive) continue;
		if (isProtectedOrganizationOwner(role)) {
			for (const permission of Object.values(ORGANIZATION_PERMISSION)) effective.add(permission);
			continue;
		}
		if (role.isSystem || !customRolesEnabled) continue;
		for (const mapping of role.permissions) {
			const key = mapping.organizationPermission.key;
			if (isOrganizationPermission(key) && !OWNER_ONLY_ORGANIZATION_PERMISSIONS.has(key)) {
				effective.add(key);
			}
		}
	}
	return effective;
}
