from rest_framework.response import Response
from rest_framework.views import APIView

from apps.domain.models import AuditLog
from apps.identity.permissions import IsAdmin


class AuditLogListView(APIView):
    permission_classes = [IsAdmin]

    def get(self, request, *args, **kwargs):
        records = (
            AuditLog.objects.select_related("actor_user", "actor_user__role", "mpa")
            .order_by("-created_at")[:500]
        )
        return Response({
            "results": [
                {
                    "id": str(record.audit_log_id),
                    "timestamp": record.created_at,
                    "user": record.actor_user.email if record.actor_user else "System",
                    "role": record.actor_user.role.role_code if record.actor_user else None,
                    "action": record.action,
                    "target": record.target_label,
                    "mpaId": str(record.mpa_id) if record.mpa_id else None,
                    "mpaName": record.mpa.name if record.mpa else None,
                    "details": record.details,
                    "status": record.status,
                    "ipAddress": record.ip_address,
                    "device": record.device,
                    "browser": record.browser,
                    "severity": record.severity,
                    "module": record.module,
                }
                for record in records
            ],
        })
