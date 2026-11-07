from django.urls import include, path

urlpatterns = [
    path("api/v1/", include("apps.core.urls")),
    path("api/v1/auth/", include("apps.identity.urls")),
    # Admin-only Research API credential management (not the /research/ data namespace).
    path("api/v1/admin/", include("apps.research.admin_urls")),
    # Researcher-facing, read-only, research-credential authenticated data API.
    path("api/v1/research/", include("apps.research.data_urls")),
    path("api/v1/", include("apps.api.urls")),
]
