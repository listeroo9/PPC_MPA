from django.urls import path

from .account_views import (
    ManagedUserDetailView,
    ManagedUserEmergencyRecoveryView,
    ManagedUserListCreateView,
    ManagedUserPasswordResetView,
    MyPasswordChangeView,
)
from .authority_nomination_views import (
    NominationAcceptView,
    NominationCancelView,
    NominationCosignView,
    NominationDeclineView,
    NominationListCreateView,
)
from .authority_revocation_views import (
    RevocationApproveView,
    RevocationCancelView,
    RevocationListCreateView,
)
from .authority_stepdown_views import StepDownView
from .authority_views import (
    EnrollmentBeginView,
    EnrollmentChallengeView,
    EnrollmentConfirmView,
    EnrollmentStatusView,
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
    path("authority/enrollment/", EnrollmentStatusView.as_view(), name="authority-enrollment-status"),
    path("authority/enrollment/challenge/", EnrollmentChallengeView.as_view(), name="authority-enrollment-challenge"),
    path("authority/enrollment/begin/", EnrollmentBeginView.as_view(), name="authority-enrollment-begin"),
    path("authority/enrollment/confirm/", EnrollmentConfirmView.as_view(), name="authority-enrollment-confirm"),
    path("authority/step-down/", StepDownView.as_view(), name="authority-step-down"),
    path("authority/revocations/", RevocationListCreateView.as_view(), name="authority-revocations"),
    path("authority/revocations/<uuid:request_id>/approve/", RevocationApproveView.as_view(), name="authority-revocation-approve"),
    path("authority/revocations/<uuid:request_id>/cancel/", RevocationCancelView.as_view(), name="authority-revocation-cancel"),
    path("authority/nominations/", NominationListCreateView.as_view(), name="authority-nominations"),
    path("authority/nominations/<uuid:request_id>/cosign/", NominationCosignView.as_view(), name="authority-nomination-cosign"),
    path("authority/nominations/<uuid:request_id>/cancel/", NominationCancelView.as_view(), name="authority-nomination-cancel"),
    path("authority/nominations/<uuid:request_id>/accept/", NominationAcceptView.as_view(), name="authority-nomination-accept"),
    path("authority/nominations/<uuid:request_id>/decline/", NominationDeclineView.as_view(), name="authority-nomination-decline"),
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
