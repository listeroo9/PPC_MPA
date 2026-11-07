from django.urls import include, path

urlpatterns = [
    path("api/v1/", include("apps.core.urls")),
    path("api/v1/auth/", include("apps.identity.urls")),
    # Admin-only Research API credential management (not the /research/ data namespace).
    path("api/v1/admin/", include("apps.research.admin_urls")),
    path("api/v1/", include("apps.api.urls")),
]
