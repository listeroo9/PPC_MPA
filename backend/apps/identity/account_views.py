from ipaddress import ip_address
from django.conf import settings
from django.db import IntegrityError
from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.throttles import CacheFailureSafeScopedRateThrottle
from apps.domain.models import ProtectedAuthorityHolder, User

from .account_serializers import (
    AdminPasswordResetSerializer,
    EmergencyAdminRecoverySerializer,
    ManagedUserDeleteSerializer,
    ManagedUserCreateSerializer,
    ManagedUserReadSerializer,
    ManagedUserUpdateSerializer,
    PasswordChangeSerializer,
)
from .account_services import (
    EmergencyRecoveryError,
    change_my_password,
    check_emergency_recovery_configured,
    create_managed_user,
    emergency_recover_admin,
    IdentityOperationError,
    permanently_delete_managed_user,
    precheck_permanent_deletion,
    record_emergency_recovery_failure,
    reset_managed_user_password,
    update_managed_user,
)
from .authority_authorization import (
    DELETE_SCOPE,
    EMERGENCY_RECOVERY_SCOPE,
    OPERATION_DELETE,
    OPERATION_CREATE,
    OPERATION_EMERGENCY_RECOVERY,
    OPERATION_PASSWORD_RESET,
    OPERATION_UPDATE,
    PASSWORD_RESET_SCOPE,
    ProtectedOperationDenied,
    authorize_protected_operation,
    create_scope,
    record_denial,
    update_scope,
)
from .permissions import IsAdmin
from apps.domain.models.enums import UserStatus
from apps.core.pagination import OperationalPageNumberPagination
from .serializers import CurrentUserSerializer


def _raise_operation_error(error):
    raise serializers.ValidationError({"detail": str(error)}) from error


def _denied_response(error):
    return Response({"detail": str(error), "code": error.code}, status=403)


def _authorize(request, *, operation, target_id, scope, values):
    return authorize_protected_operation(
        actor=request.user,
        operation=operation,
        target_id=target_id,
        scope=scope,
        current_password=values.get("authority_password"),
        code=values.get("authority_code"),
    )


class AdminTargetPasswordResetThrottle(CacheFailureSafeScopedRateThrottle):
    def get_cache_key(self, request, view):
        user_id = view.kwargs.get("user_id")
        if not User.objects.filter(
            pk=user_id,
            role__role_code="admin",
        ).exists():
            return None
        return super().get_cache_key(request, view)


class MyPasswordChangeView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = PasswordChangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user = change_my_password(
                user_id=request.user.user_id,
                **serializer.validated_data,
            )
        except IdentityOperationError as error:
            _raise_operation_error(error)
        return Response(CurrentUserSerializer(user).data)


class ManagedUserListFilters(serializers.Serializer):
    search = serializers.CharField(
        required=False,
        max_length=settings.API_MAX_SEARCH_QUERY_LENGTH,
        trim_whitespace=True,
    )
    role = serializers.ChoiceField(
        required=False,
        choices=(("admin", "Admin"), ("staff", "Staff")),
    )
    status = serializers.ChoiceField(required=False, choices=UserStatus.choices)
    ordering = serializers.ChoiceField(
        required=False,
        choices=(
            ("display_name", "Name"),
            ("-display_name", "Name descending"),
            ("email", "Email"),
            ("-email", "Email descending"),
            ("created_at", "Created"),
            ("-created_at", "Created descending"),
        ),
    )


class ManagedUserListCreateView(GenericAPIView):
    permission_classes = [IsAdmin]
    pagination_class = OperationalPageNumberPagination

    def get(self, request):
        filter_params = request.query_params.copy()
        filter_params.pop("page", None)
        filter_params.pop("page_size", None)
        filters = ManagedUserListFilters(data=filter_params)
        filters.is_valid(raise_exception=True)
        values = filters.validated_data
        ordering = values.get("ordering", "display_name")
        users = User.objects.select_related("role").filter(deleted_at__isnull=True)
        if values.get("search"):
            users = users.filter(
                Q(display_name__icontains=values["search"])
                | Q(email__icontains=values["search"])
            )
        if values.get("role"):
            users = users.filter(role__role_code=values["role"])
        if values.get("status"):
            users = users.filter(status=values["status"])
        users = users.order_by(ordering, "user_id")
        page = self.paginate_queryset(users)
        return self.get_paginated_response(
            ManagedUserReadSerializer(page, many=True).data
        )

    def post(self, request):
        serializer = ManagedUserCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        scope = create_scope(values["role"], values["email"])
        try:
            authorization = (
                _authorize(request, operation=OPERATION_CREATE, target_id=None, scope=scope, values=values)
                if scope
                else None
            )
            user = create_managed_user(
                actor=request.user,
                display_name=values["display_name"],
                email=values["email"],
                role_code=values["role"],
                initial_password=values["initial_password"],
                status=values["status"],
                authorization=authorization,
            )
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(
                    actor_id=request.user.user_id, operation=OPERATION_CREATE, scope=scope,
                    target_id=None, reason=error.reason,
                )
            return _denied_response(error)
        except IdentityOperationError as error:
            _raise_operation_error(error)
        except IntegrityError as error:
            raise serializers.ValidationError(
                {"email": "An account with this email already exists."}
            ) from error
        return Response(ManagedUserReadSerializer(user).data, status=201)


def _authorize_admin_deletion_request(request, user_id, values, authority_code):
    """Protected Authority for deleting an ADMIN (Staff deletion keeps its existing rules; an own-account
    request is refused by the service). Only an active holder is told why a deletion is impossible, and only
    then is a one-time code spent, so a deletion that cannot succeed never burns a code."""
    target = User.objects.select_related("role").filter(pk=user_id, deleted_at__isnull=True).first()
    if target is None:
        raise User.DoesNotExist
    if target.role.role_code != "admin" or target.pk == request.user.pk:
        return None
    is_holder = ProtectedAuthorityHolder.objects.filter(user_id=request.user.pk, status="active").exists()
    if is_holder:
        precheck_permanent_deletion(actor_id=request.user.user_id, user_id=target.pk)
    return authorize_protected_operation(
        actor=request.user,
        operation=OPERATION_DELETE,
        target_id=target.pk,
        scope=DELETE_SCOPE,
        current_password=values.get("current_password"),
        code=authority_code,
    )


class AdminUserDeleteThrottle(CacheFailureSafeScopedRateThrottle):
    pass


class ManagedUserDetailView(APIView):
    permission_classes = [IsAdmin]
    throttle_scope = "admin_user_delete"

    def get_throttles(self):
        if self.request.method == "DELETE":
            return [AdminUserDeleteThrottle()]
        return super().get_throttles()

    def get(self, request, user_id):
        user = get_object_or_404(
            User.objects.select_related("role"),
            pk=user_id,
            deleted_at__isnull=True,
        )
        return Response(ManagedUserReadSerializer(user).data)

    def patch(self, request, user_id):
        serializer = ManagedUserUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        target = User.objects.select_related("role").filter(pk=user_id, deleted_at__isnull=True).first()
        if target is None:
            return Response({"detail": "Not found."}, status=404)
        scope = update_scope(
            target, values.get("role"), values.get("status"), values.get("email"), request.user.user_id
        )
        # Own-account changes are refused by the existing self-management rules; no code is spent on them.
        needs_authority = bool(scope) and target.pk != request.user.pk
        try:
            authorization = (
                _authorize(request, operation=OPERATION_UPDATE, target_id=target.pk, scope=scope, values=values)
                if needs_authority
                else None
            )
            user = update_managed_user(
                actor=request.user,
                user_id=user_id,
                display_name=values.get("display_name"),
                email=values.get("email"),
                role_code=values.get("role"),
                status=values.get("status"),
                authorization=authorization,
            )
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(
                    actor_id=request.user.user_id, operation=OPERATION_UPDATE, scope=scope,
                    target_id=target.pk, reason=error.reason,
                )
            return _denied_response(error)
        except User.DoesNotExist:
            return Response({"detail": "Not found."}, status=404)
        except IntegrityError as error:
            raise serializers.ValidationError(
                {"email": "An account with this email already exists."}
            ) from error
        except IdentityOperationError as error:
            _raise_operation_error(error)
        return Response(ManagedUserReadSerializer(user).data)

    _authorize_admin_deletion = staticmethod(_authorize_admin_deletion_request)

    def delete(self, request, user_id):
        serializer = ManagedUserDeleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = dict(serializer.validated_data)
        authority_code = values.pop("authority_code", None)
        try:
            authorization = self._authorize_admin_deletion(request, user_id, values, authority_code)
            permanently_delete_managed_user(
                actor_id=request.user.user_id,
                user_id=user_id,
                authorization=authorization,
                **values,
            )
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(
                    actor_id=request.user.user_id, operation=OPERATION_DELETE,
                    scope=DELETE_SCOPE, target_id=user_id, reason=error.reason,
                )
            return _denied_response(error)
        except User.DoesNotExist:
            return Response({"detail": "Not found."}, status=404)
        except IdentityOperationError as error:
            _raise_operation_error(error)
        return Response(status=204)


class ManagedUserPasswordResetView(APIView):
    permission_classes = [IsAdmin]
    throttle_classes = [AdminTargetPasswordResetThrottle]
    throttle_scope = "admin_password_reset"

    def post(self, request, user_id):
        serializer = AdminPasswordResetSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        target = User.objects.select_related("role").filter(pk=user_id, deleted_at__isnull=True).first()
        if target is None:
            return Response({"detail": "Not found."}, status=404)
        # Another Admin's password needs Protected Authority; Staff targets are unchanged. Your own account
        # is refused by the existing self-management rule without spending a code.
        needs_authority = target.role.role_code == "admin" and target.pk != request.user.pk
        try:
            authorization = (
                _authorize(
                    request, operation=OPERATION_PASSWORD_RESET, target_id=target.pk,
                    scope=PASSWORD_RESET_SCOPE, values=values,
                )
                if needs_authority
                else None
            )
            user = reset_managed_user_password(
                actor=request.user,
                user_id=user_id,
                temporary_password=values["temporary_password"],
                confirm_temporary_password=values["confirm_temporary_password"],
                authorization=authorization,
            )
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(
                    actor_id=request.user.user_id, operation=OPERATION_PASSWORD_RESET,
                    scope=PASSWORD_RESET_SCOPE, target_id=target.pk, reason=error.reason,
                )
            return _denied_response(error)
        except User.DoesNotExist:
            return Response({"detail": "Not found."}, status=404)
        except IdentityOperationError as error:
            _raise_operation_error(error)
        return Response(ManagedUserReadSerializer(user).data)


class ManagedUserEmergencyRecoveryView(APIView):
    permission_classes = [IsAdmin]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "admin_emergency_recovery"

    def post(self, request, user_id):
        serializer = EmergencyAdminRecoverySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = dict(serializer.validated_data)
        authority_code = values.pop("authority_code", None)
        try:
            # Refuse BEFORE spending a one-time code on a request that cannot proceed anyway.
            check_emergency_recovery_configured()
            authorization = self._authorize_eligible_target(request, user_id, values, authority_code)
            target, temporary_password = emergency_recover_admin(
                actor_id=request.user.user_id,
                target_id=user_id,
                request_ip=_request_ip(request),
                authorization=authorization,
                **values,
            )
        except User.DoesNotExist:
            _record_recovery_failure(request, user_id, "target_not_found")
            return Response({"detail": "Not found."}, status=404)
        except ProtectedOperationDenied as error:
            if error.reason == "authorization_missing_or_mismatched":
                record_denial(
                    actor_id=request.user.user_id, operation=OPERATION_EMERGENCY_RECOVERY,
                    scope=EMERGENCY_RECOVERY_SCOPE, target_id=user_id, reason=error.reason,
                )
            return _denied_response(error)
        except EmergencyRecoveryError as error:
            _record_recovery_failure(request, user_id, error.reason)
            raise serializers.ValidationError({"detail": str(error)}) from error
        except IntegrityError:
            # Database protections (for example the holder trigger) are a backstop, never a 500.
            _record_recovery_failure(request, user_id, "database_protection")
            raise serializers.ValidationError(
                {"detail": "Emergency recovery cannot be used on this account."}
            ) from None
        return Response(
            {
                "detail": "Emergency recovery completed. The target account remains suspended.",
                "target": ManagedUserReadSerializer(target).data,
                "temporary_password": temporary_password,
            }
        )

    @staticmethod
    def _authorize_eligible_target(request, user_id, values, authority_code):
        """Protected Authority for an eligible target; ``None`` for requests the service rejects anyway
        (unknown, non-Admin, own or inactive target), so those never spend a code."""
        target = User.objects.select_related("role").filter(pk=user_id, deleted_at__isnull=True).first()
        if target is None:
            raise User.DoesNotExist
        holder_blocked = ProtectedAuthorityHolder.objects.filter(user_id=target.pk).exclude(status="revoked").exists()
        if holder_blocked:
            raise EmergencyRecoveryError(
                "Emergency recovery cannot be used on a Protected Authority holder.",
                "target_is_authority_holder",
            )
        eligible = (
            target.role.role_code == "admin"
            and target.pk != request.user.pk
            and target.status == "active"
            and not target.must_change_password
        )
        if not eligible:
            return None
        return authorize_protected_operation(
            actor=request.user,
            operation=OPERATION_EMERGENCY_RECOVERY,
            target_id=target.pk,
            scope=EMERGENCY_RECOVERY_SCOPE,
            current_password=values.get("current_password"),
            code=authority_code,
        )


def _request_ip(request):
    remote_addr = request.META.get("REMOTE_ADDR")
    if not remote_addr:
        return None
    try:
        return str(ip_address(remote_addr))
    except ValueError:
        return None


def _record_recovery_failure(request, target_id, reason):
    record_emergency_recovery_failure(
        actor_id=request.user.user_id,
        target_id=target_id,
        reason=reason,
        request_ip=_request_ip(request),
    )
