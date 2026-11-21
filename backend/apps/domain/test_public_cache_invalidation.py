import uuid
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import Mock, patch

from django.test import SimpleTestCase

from apps.core.public_cache import PUBLIC_MPA_CACHE_KEY
from apps.domain.services import mpas, spatial_components
from apps.domain.services.approvals import decisions
from apps.domain.services.approvals.handlers import AppliedApproval
from apps.domain.services import boundary_versions


class PublicMpaInvalidationWiringTests(SimpleTestCase):
    def test_mpa_create_and_metadata_update_schedule_invalidation(self):
        actor = SimpleNamespace()
        created = SimpleNamespace(mpa_id=uuid.uuid4())
        with (
            patch("apps.domain.services.mpas.Mpa.objects.create", return_value=created),
            patch("apps.domain.services.mpas._record_mpa_audit"),
            patch(
                "apps.domain.services.mpas.invalidate_public_cache_on_commit"
            ) as invalidate,
        ):
            mpas.create_mpa.__wrapped__(
                actor=actor,
                name="Public MPA",
                mpa_type="marine sanctuary",
            )

        invalidate.assert_called_once_with(PUBLIC_MPA_CACHE_KEY)

        current = SimpleNamespace(
            mpa_id=uuid.uuid4(),
            name="Old name",
            mpa_type="marine sanctuary",
            status="active",
            archived_at=None,
            save=Mock(),
        )
        queryset = Mock()
        queryset.filter.return_value.first.return_value = current
        with (
            patch(
                "apps.domain.services.mpas.Mpa.objects.select_for_update",
                return_value=queryset,
            ),
            patch("apps.domain.services.mpas._record_mpa_audit"),
            patch(
                "apps.domain.services.mpas.invalidate_public_cache_on_commit"
            ) as invalidate,
        ):
            mpas.update_mpa.__wrapped__(
                mpa_id=current.mpa_id,
                actor=actor,
                name="Updated name",
            )

        invalidate.assert_called_once_with(PUBLIC_MPA_CACHE_KEY)

    def test_component_create_and_metadata_update_schedule_invalidation(self):
        actor = SimpleNamespace()
        mpa = SimpleNamespace(mpa_id=uuid.uuid4())
        component = SimpleNamespace(spatial_component_id=uuid.uuid4())
        values = {
            "name": "Reserve",
            "component_type": "reserve",
            "display_order": 0,
        }
        with (
            patch(
                "apps.domain.services.spatial_components._get_active_mpa_for_update",
                return_value=mpa,
            ),
            patch(
                "apps.domain.services.spatial_components.MpaSpatialComponent.objects.create",
                return_value=component,
            ),
            patch("apps.domain.services.spatial_components._record_component_audit"),
            patch(
                "apps.domain.services.spatial_components.invalidate_public_cache_on_commit"
            ) as invalidate,
        ):
            spatial_components.create_spatial_component.__wrapped__(
                mpa_id=mpa.mpa_id,
                actor=actor,
                **values,
            )

        invalidate.assert_called_once_with(PUBLIC_MPA_CACHE_KEY)

        current = SimpleNamespace(
            spatial_component_id=uuid.uuid4(),
            mpa_id=mpa.mpa_id,
            name="Old reserve",
            component_type="reserve",
            display_order=0,
            status="active",
            retired_at=None,
            parent_component_id=None,
            save=Mock(),
        )
        queryset = Mock()
        queryset.filter.return_value.first.return_value = current
        with (
            patch(
                "apps.domain.services.spatial_components.MpaSpatialComponent.objects.select_for_update",
                return_value=queryset,
            ),
            patch(
                "apps.domain.services.spatial_components._get_active_mpa_for_update",
                return_value=mpa,
            ),
            patch("apps.domain.services.spatial_components._record_component_audit"),
            patch(
                "apps.domain.services.spatial_components.invalidate_public_cache_on_commit"
            ) as invalidate,
        ):
            spatial_components.update_spatial_component.__wrapped__(
                component_id=current.spatial_component_id,
                actor=actor,
                name="Updated reserve",
            )

        invalidate.assert_called_once_with(PUBLIC_MPA_CACHE_KEY)

    def test_legacy_boundary_suppression_on_draft_creation_invalidates(self):
        component = SimpleNamespace(
            spatial_component_id=uuid.uuid4(),
            mpa_id=uuid.uuid4(),
            name="Reserve",
        )
        version = SimpleNamespace(boundary_version_id=uuid.uuid4())

        with (
            patch(
                "apps.domain.services.boundary_versions.transaction.atomic",
                return_value=nullcontext(),
            ),
            patch(
                "apps.domain.services.boundary_versions._geometry_from_geojson",
                return_value=object(),
            ),
            patch(
                "apps.domain.services.boundary_versions._locked_active_component",
                return_value=(component, object()),
            ),
            patch(
                "apps.domain.services.boundary_versions._resolve_source_ordinance",
                return_value=None,
            ),
            patch(
                "apps.domain.services.boundary_versions._validate_revision"
            ),
            patch(
                "apps.domain.services.boundary_versions.MpaComponentBoundaryVersion.objects.create",
                return_value=version,
            ),
            patch("apps.domain.services.boundary_versions._record_boundary_audit"),
            patch(
                "apps.domain.services.boundary_versions.invalidate_public_cache_on_commit"
            ) as invalidate,
        ):
            boundary_versions.create_boundary_draft(
                component_id=component.spatial_component_id,
                actor=SimpleNamespace(),
                geometry={"type": "MultiPolygon", "coordinates": []},
            )

        invalidate.assert_called_once_with(PUBLIC_MPA_CACHE_KEY)

    def test_approved_mpa_component_and_boundary_changes_invalidate(self):
        reviewer = SimpleNamespace()
        for request_type, action in (
            ("mpa", "archive"),
            ("mpa_component", "retire"),
            ("mpa_boundary", "update"),
        ):
            with self.subTest(request_type=request_type):
                request = SimpleNamespace(
                    request_type=request_type,
                    action=action,
                    status="pending",
                    # Retiring a component is now checked for public-visibility impact (Phase 2E-H), which reads the target MPA.
                    target_mpa_id=None,
                    save=Mock(),
                )
                with (
                    patch(
                        "apps.domain.services.approvals.decisions.transaction.atomic",
                        return_value=nullcontext(),
                    ),
                    patch(
                        "apps.domain.services.approvals.decisions._reviewer_for_update",
                        return_value=reviewer,
                    ),
                    patch(
                        "apps.domain.services.approvals.decisions._locked_pending_request",
                        return_value=request,
                    ),
                    patch(
                        "apps.domain.services.approvals.decisions.apply_approval",
                        return_value=AppliedApproval(),
                    ),
                    patch(
                        "apps.domain.services.approvals.decisions.record_decision_side_effects"
                    ),
                    patch(
                        "apps.domain.services.approvals.decisions.invalidate_public_cache_on_commit"
                    ) as invalidate,
                ):
                    decisions.approve_request(uuid.uuid4(), reviewer)

                invalidate.assert_called_once_with(PUBLIC_MPA_CACHE_KEY)
