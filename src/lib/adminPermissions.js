import { isRootAdmin } from "../../supabase/functions/admin-users/policy.js";
export { isRootAdmin } from "../../supabase/functions/admin-users/policy.js";

export const ADMIN_PERMISSION_OPTIONS = [
  { id: "overview", label: "Overview", description: "View dashboard metrics and activity." },
  { id: "team", label: "Team", description: "Add, edit, and remove team profiles." },
  { id: "events", label: "Events", description: "Create, edit, and remove club events." },
  { id: "registrations", label: "Registrations", description: "Review applicants and control intake." },
  { id: "forms", label: "Forms", description: "Create forms, publish them, and read responses." },
  { id: "absence", label: "Absence", description: "Create attendance sessions, record presence, and manage warnings." },
  { id: "social_media", label: "Social Media", description: "View connected Instagram and TikTok analytics." },
  { id: "club_wear", label: "Club wear", description: "Issue and return Team hoodies and T-shirts." },
  { id: "votes", label: "Votes", description: "Manage polls and results." },
  { id: "certificates", label: "Certificates", description: "Issue signed certificates and manage eligibility." },
  { id: "users", label: "Admin users", description: "View admin accounts. Only the root admin can create, edit, or delete them." },
];

const VALID_PERMISSIONS = new Set(ADMIN_PERMISSION_OPTIONS.map((item) => item.id));

export function getAdminPermissions(user) {
  if (user?.app_metadata?.club_admin !== true) return [];
  if (isRootAdmin(user)) return ADMIN_PERMISSION_OPTIONS.map((item) => item.id);
  const stored = user.app_metadata.club_permissions;
  if (!Array.isArray(stored)) return ADMIN_PERMISSION_OPTIONS.map((item) => item.id);
  return [...new Set(["overview", ...stored.filter((permission) => VALID_PERMISSIONS.has(permission))])];
}

export function hasAdminPermission(user, permission) {
  return getAdminPermissions(user).includes(permission);
}

export function isLegacyFullAccess(user) {
  return user?.app_metadata?.club_admin === true && !Array.isArray(user.app_metadata.club_permissions);
}
