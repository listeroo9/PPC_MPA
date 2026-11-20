"""GET /api/v1/research/access/ — the caller's own effective access (Phase 2C-C).

The ONLY research view exempt from declaring a dataset: it reads nothing but the
authenticated credential's own grant. It is not a discovery endpoint:

* datasets granted as ``all`` list NO records (just the mode);
* ``selected`` datasets list exactly the granted ids, each with
  ``currently_available`` (does the record still pass that dataset's target
  eligibility?). A label is given only while the record is available; an
  unavailable record shows no label and no reason.

Never returned: token, digest, Admin notes, request/grant internals, other
credentials' data, or any record outside the caller's grant.
"""

from rest_framework.response import Response

from apps.domain.models import Mpa, Ordinance

from .access_scope import (
    FILTER_PARAMETER,
    TARGET_KIND_MPA,
    TARGET_KIND_ORDINANCE,
    target_kind_for_scope,
)
from .data_views import _ResearchDataView
from .pagination import ResearchPageNumberPagination
from .permissions import IsResearchClient
from .scopes import ECOSYSTEMS_READ, EFFECTIVENESS_READ, INCIDENT_STATS_READ, MPAS_READ, SPATIAL_READ
from .throttles import ResearchClientRateThrottle

# Target eligibility per dataset, mirroring each dataset's selector at the target level:
# MPA metadata and spatial need an active, unarchived, undeleted MPA; ecosystem, MEAT and
# incident statistics keep archived/inactive MPAs and only exclude deleted ones.
_STRICT_MPA_DATASETS = frozenset({MPAS_READ, SPATIAL_READ})
_UNDELETED_MPA_DATASETS = frozenset({ECOSYSTEMS_READ, EFFECTIVENESS_READ, INCIDENT_STATS_READ})


def _mpa_available(scope, row):
    if row is None or row["deleted_at"] is not None:
        return False
    if scope in _STRICT_MPA_DATASETS:
        return row["status"] == "active" and row["archived_at"] is None
    return scope in _UNDELETED_MPA_DATASETS


def _ordinance_available(row):
    return row is not None and row["deleted_at"] is None


class ResearchAccessSummaryView(_ResearchDataView):
    research_scope_exempt = True
    permission_classes = [IsResearchClient]

    def get(self, request):
        principal = request.user
        selected_mpa_ids, selected_ordinance_ids = set(), set()
        for scope, target, _ in principal.grants:
            if not target.is_all:
                bucket = selected_ordinance_ids if target_kind_for_scope(scope) == TARGET_KIND_ORDINANCE else selected_mpa_ids
                bucket.update(target.ids)

        mpas = {
            row["mpa_id"]: row
            for row in Mpa.objects.filter(mpa_id__in=selected_mpa_ids).values(
                "mpa_id", "name", "status", "archived_at", "deleted_at"
            )
        } if selected_mpa_ids else {}
        ordinances = {
            row["ordinance_id"]: row
            for row in Ordinance.objects.filter(ordinance_id__in=selected_ordinance_ids).values(
                "ordinance_id", "ordinance_number", "title", "deleted_at"
            )
        } if selected_ordinance_ids else {}

        datasets = []
        for scope, target, _ in principal.grants:
            kind = target_kind_for_scope(scope)
            entry = {
                "scope": scope,
                "target_kind": kind,
                "target_mode": target.mode,
                "target_filter": FILTER_PARAMETER[kind],
            }
            if not target.is_all:
                targets = []
                for target_id in sorted(target.ids, key=str):
                    if kind == TARGET_KIND_MPA:
                        row = mpas.get(target_id)
                        available = _mpa_available(scope, row)
                        label = row["name"] if available else None
                    else:
                        row = ordinances.get(target_id)
                        available = _ordinance_available(row)
                        label = f"{row['ordinance_number']} — {row['title']}" if available else None
                    targets.append({"id": str(target_id), "label": label, "currently_available": available})
                entry["targets"] = targets
            datasets.append(entry)

        paginator = ResearchPageNumberPagination()
        self.research_result_count = len(datasets)
        return Response(
            {
                "credential": {
                    "name": principal.client_name,
                    "organization": principal.organization,
                    "token_prefix": principal.token_prefix,
                    "expires_at": principal.expires_at,
                },
                "datasets": datasets,
                "limits": {
                    "rate": ResearchClientRateThrottle().get_rate(),
                    "page_size_default": paginator.page_size,
                    "page_size_max": paginator.max_page_size,
                },
            }
        )
