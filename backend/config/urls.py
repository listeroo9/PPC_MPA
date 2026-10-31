from django.urls import include, path

urlpatterns = [
    path("api/v1/", include("apps.core.urls")),
    path("api/v1/auth/", include("apps.identity.urls")),
    path("api/v1/", include("apps.api.urls")),
]
