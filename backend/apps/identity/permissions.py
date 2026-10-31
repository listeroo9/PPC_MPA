from rest_framework.permissions import BasePermission


class _RolePermission(BasePermission):
    required_role_code = None

    def has_permission(self, request, view):
        user = request.user
        return bool(
            user
            and user.is_authenticated
            and user.status == "active"
            and not user.must_change_password
            and user.role_code == self.required_role_code
        )


class IsAdmin(_RolePermission):
    required_role_code = "admin"


class IsStaff(_RolePermission):
    required_role_code = "staff"


class IsAdminOrStaff(BasePermission):
    allowed_role_codes = {"admin", "staff"}

    def has_permission(self, request, view):
        user = request.user
        return bool(
            user
            and user.is_authenticated
            and user.status == "active"
            and not user.must_change_password
            and user.role_code in self.allowed_role_codes
        )
