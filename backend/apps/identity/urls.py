from django.urls import path

from .account_views import (
    ManagedUserDetailView,
    ManagedUserEmergencyRecoveryView,
    ManagedUserListCreateView,
    ManagedUserPasswordResetView,
    MyPasswordChangeView,
)
from .views import (
    CurrentUserView,
    EmailVerificationResendView,
    EmailVerificationVerifyView,
    LoginMfaResendView,
    LoginMfaVerifyView,
    LoginView,
    LogoutView,
    RefreshView,
)

urlpatterns = [
    path("login/", LoginView.as_view(), name="auth-login"),
    path("login/verify/", LoginMfaVerifyView.as_view(), name="auth-login-verify"),
    path("login/resend/", LoginMfaResendView.as_view(), name="auth-login-resend"),
    path(
        "email-verification/verify/",
        EmailVerificationVerifyView.as_view(),
        name="auth-email-verification-verify",
    ),
    path(
        "email-verification/resend/",
        EmailVerificationResendView.as_view(),
        name="auth-email-verification-resend",
    ),
    path("me/", CurrentUserView.as_view(), name="auth-me"),
    path("refresh/", RefreshView.as_view(), name="auth-refresh"),
    path("logout/", LogoutView.as_view(), name="auth-logout"),
    path("change-password/", MyPasswordChangeView.as_view(), name="auth-change-password"),
    path("users/", ManagedUserListCreateView.as_view(), name="managed-user-list-create"),
    path("users/<uuid:user_id>/", ManagedUserDetailView.as_view(), name="managed-user-detail"),
    path(
        "users/<uuid:user_id>/reset-password/",
        ManagedUserPasswordResetView.as_view(),
        name="managed-user-password-reset",
    ),
    path(
        "users/<uuid:user_id>/emergency-recover/",
        ManagedUserEmergencyRecoveryView.as_view(),
        name="managed-user-emergency-recovery",
    ),
]
