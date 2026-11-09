from django.urls import include, path

from apps.research import request_urls as research_request_urls

urlpatterns = [
    path("api/v1/", include("apps.core.urls")),
    path("api/v1/auth/", include("apps.identity.urls")),
    # Admin-only Research API credential management (not the /research/ data namespace).
    path("api/v1/admin/", include("apps.research.admin_urls")),
    # Research access request workflow: anonymous submit/claim (throttled) and Admin review.
    path("api/v1/public/research-access/", include(research_request_urls.public_urlpatterns)),
    path("api/v1/admin/research-access-requests/", include(research_request_urls.admin_urlpatterns)),
    # Researcher-facing, read-only, research-credential authenticated data API.
    path("api/v1/research/", include("apps.research.data_urls")),
    path("api/v1/", include("apps.api.urls")),
]
