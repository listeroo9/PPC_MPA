export type AppRole = "admin" | "staff";

export function hasRolePermission(role: AppRole | undefined, requiredRole: AppRole): boolean {
  if (!role) return false;
  return role === "admin" || role === requiredRole;
}
