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
from apps.domain.models import User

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
    create_managed_user,
    emergency_recover_admin,
    IdentityOperationError,
    permanently_delete_managed_user,
    record_emergency_recovery_failure,
    reset_managed_user_password,
    update_managed_user,
)
from .permissions import IsAdmin
from apps.domain.models.enums import UserStatus
from apps.core.pagination import OperationalPageNumberPagination
from .serializers import CurrentUserSerializer


def _raise_operation_error(error):
    raise serializers.ValidationError({"detail": str(error)}) from error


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
        users = User.objects.select_related("role")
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
        try:
            user = create_managed_user(
                actor=request.user,
                display_name=values["display_name"],
                email=values["email"],
                role_code=values["role"],
                initial_password=values["initial_password"],
                status=values["status"],
            )
        except IdentityOperationError as error:
            _raise_operation_error(error)
        except IntegrityError as error:
            raise serializers.ValidationError(
                {"email": "An account with this email already exists."}
            ) from error
        return Response(ManagedUserReadSerializer(user).data, status=201)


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
        )
        return Response(ManagedUserReadSerializer(user).data)

    def patch(self, request, user_id):
        serializer = ManagedUserUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user = update_managed_user(
                actor=request.user,
                user_id=user_id,
                display_name=serializer.validated_data.get("display_name"),
                email=serializer.validated_data.get("email"),
                role_code=serializer.validated_data.get("role"),
                status=serializer.validated_data.get("status"),
            )
        except User.DoesNotExist:
            return Response({"detail": "Not found."}, status=404)
        except IntegrityError as error:
            raise serializers.ValidationError(
                {"email": "An account with this email already exists."}
            ) from error
        except IdentityOperationError as error:
            _raise_operation_error(error)
        return Response(ManagedUserReadSerializer(user).data)

    def delete(self, request, user_id):
        serializer = ManagedUserDeleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            permanently_delete_managed_user(
                actor_id=request.user.user_id,
                user_id=user_id,
                **serializer.validated_data,
            )
        except User.DoesNotExist:
            return Response({"detail": "Not found."}, status=404)
        except IntegrityError:
            return Response(
                {
                    "detail": (
                        "This account has related records and cannot be permanently "
                        "deleted. Deactivate it instead."
                    )
                },
                status=409,
            )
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
        try:
            user = reset_managed_user_password(
                actor=request.user,
                user_id=user_id,
                temporary_password=serializer.validated_data["temporary_password"],
                confirm_temporary_password=serializer.validated_data[
                    "confirm_temporary_password"
                ],
                current_password=serializer.validated_data.get("current_password"),
                recovery_key=serializer.validated_data.get("recovery_key"),
            )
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
        try:
            target, temporary_password = emergency_recover_admin(
                actor_id=request.user.user_id,
                target_id=user_id,
                request_ip=_request_ip(request),
                **serializer.validated_data,
            )
        except User.DoesNotExist:
            _record_recovery_failure(request, user_id, "target_not_found")
            return Response({"detail": "Not found."}, status=404)
        except EmergencyRecoveryError as error:
            _record_recovery_failure(request, user_id, error.reason)
            raise serializers.ValidationError({"detail": str(error)}) from error
        return Response(
            {
                "detail": "Emergency recovery completed. The target account remains suspended.",
                "target": ManagedUserReadSerializer(target).data,
                "temporary_password": temporary_password,
            }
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
