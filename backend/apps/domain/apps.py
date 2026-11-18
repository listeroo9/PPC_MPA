from django.apps import AppConfig


class DomainConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.domain"
    label = "domain"
    verbose_name = "Existing MPA domain schema"

    def ready(self):
        from django.db.models.signals import pre_save

        from apps.domain.models import AuditLog
        from apps.domain.services.approvals.proposals import (
            attribute_audit_entry_on_save,
        )

        # Links audit rows written while an approved proposal is applied to
        # the approval request and its requester (no effect otherwise).
        pre_save.connect(
            attribute_audit_entry_on_save,
            sender=AuditLog,
            dispatch_uid="approval_proposal_audit_attribution",
        )

        # Proposal operations are registered once per process at startup, so
        # every web worker, management command and test run has the same set.
        from apps.domain.services.approvals.mpa_operations import (
            register_mpa_proposal_operations,
        )
        from apps.domain.services.approvals.ordinance_operations import (
            register_ordinance_proposal_operations,
        )
        from apps.domain.services.approvals.ordinance_legal_layer_operations import (
            register_ordinance_legal_layer_operations,
        )

        from apps.domain.services.approvals.mpa_create_operation import (
            register_mpa_create_proposal_operation,
        )

        register_mpa_proposal_operations()
        register_ordinance_proposal_operations()
        register_ordinance_legal_layer_operations()
        register_mpa_create_proposal_operation()
