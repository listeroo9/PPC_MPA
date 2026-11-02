from rest_framework import serializers, status
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.throttles import CacheFailureSafeScopedRateThrottle
from .account_serializers import MyProfileUpdateSerializer
from .account_services import IdentityOperationError, update_my_profile
from .serializers import (
    CurrentUserSerializer,
    LoginMfaChallengeSerializer,
    LoginMfaVerifySerializer,
    LoginSerializer,
    RefreshSerializer,
)
from .services import (
    InvalidCredentials,
    InvalidMfaChallenge,
    InvalidRefreshToken,
    authenticate_email_password,
    create_login_mfa_challenge,
    issue_login_tokens,
    revoke_refresh_token,
    rotate_refresh_token,
    verify_login_mfa_challenge,
)


class LoginView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "auth_login"

    def post(self, request):
        serializer = LoginSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            challenge = create_login_mfa_challenge(
                serializer.validated_data["email"],
                serializer.validated_data["password"],
            )
        except InvalidCredentials:
            return Response(
                {"detail": "Invalid credentials."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        response = LoginMfaChallengeSerializer(challenge).data
        response["message"] = "MFA challenge sent."
        return Response(response)


class LoginMfaVerifyView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "auth_mfa_verify"

    def post(self, request):
        serializer = LoginMfaVerifySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user = verify_login_mfa_challenge(
                str(serializer.validated_data["challenge_id"]),
                serializer.validated_data["otp"],
            )
        except InvalidMfaChallenge:
            return Response(
                {"detail": "Invalid or expired OTP challenge."},
                status=status.HTTP_401_UNAUTHORIZED,
            )

        tokens = issue_login_tokens(user)
        return Response({**tokens, "user": CurrentUserSerializer(user).data})


class CurrentUserView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(CurrentUserSerializer(request.user).data)

    def patch(self, request):
        serializer = MyProfileUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            user = update_my_profile(
                user_id=request.user.user_id,
                display_name=serializer.validated_data["display_name"],
            )
        except IdentityOperationError as error:
            raise serializers.ValidationError({"detail": str(error)}) from error
        return Response(CurrentUserSerializer(user).data)


class RefreshView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [CacheFailureSafeScopedRateThrottle]
    throttle_scope = "auth_refresh"

    def post(self, request):
        serializer = RefreshSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            tokens = rotate_refresh_token(serializer.validated_data["refresh"])
        except InvalidRefreshToken:
            return Response(
                {"detail": "Invalid refresh token."},
                status=status.HTTP_401_UNAUTHORIZED,
            )
        return Response(tokens)


class LogoutView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = RefreshSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            revoke_refresh_token(
                serializer.validated_data["refresh"],
                request.user,
            )
        except InvalidRefreshToken:
            return Response(
                {"detail": "Invalid refresh token."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response(status=status.HTTP_205_RESET_CONTENT)
