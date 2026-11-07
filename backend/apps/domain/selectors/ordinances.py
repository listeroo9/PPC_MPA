from django.db.models import Count, Prefetch, Q

from apps.domain.models import (
    Ordinance,
    OrdinanceDate,
    OrdinanceMpa,
    OrdinanceRelationship,
    OrdinanceRule,
)


def list_ordinances():
    return (
        Ordinance.objects.filter(deleted_at__isnull=True)
        .annotate(
            incoming_relationship_count=Count(
                "incoming_relationships", distinct=True
            ),
            outgoing_relationship_count=Count(
                "outgoing_relationships", distinct=True
            ),
        )
        .order_by("ordinance_number", "ordinance_id")
    )


def get_ordinance(ordinance_id):
    links = OrdinanceMpa.objects.select_related("mpa").order_by("mpa__name")
    dates = OrdinanceDate.objects.order_by("date_role", "date_value")
    return (
        Ordinance.objects.filter(deleted_at__isnull=True)
        .prefetch_related(
            Prefetch("mpa_links", queryset=links, to_attr="api_mpa_links"),
            Prefetch("dates", queryset=dates, to_attr="api_date_roles"),
        )
        .annotate(
            incoming_relationship_count=Count(
                "incoming_relationships", distinct=True
            ),
            outgoing_relationship_count=Count(
                "outgoing_relationships", distinct=True
            ),
        )
        .filter(ordinance_id=ordinance_id)
    )


def list_ordinance_relationships(ordinance_id):
    return (
        OrdinanceRelationship.objects.filter(
            Q(source_ordinance_id=ordinance_id)
            | Q(target_ordinance_id=ordinance_id)
        )
        .select_related("source_ordinance", "target_ordinance")
        .order_by("effective_date", "created_at", "relationship_id")
    )


def list_ordinance_rules(ordinance_id, component_id=None):
    rules = OrdinanceRule.objects.filter(ordinance_id=ordinance_id).select_related(
        "spatial_component", "section"
    )
    if component_id is not None:
        rules = rules.filter(
            Q(spatial_component_id__isnull=True)
            | Q(spatial_component_id=component_id)
        )
    return rules.order_by("rule_type", "created_at", "rule_id")
