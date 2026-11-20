from rest_framework.utils.urls import replace_query_param

from apps.core.pagination import OperationalPageNumberPagination


class ResearchPageNumberPagination(OperationalPageNumberPagination):
    """Operational pagination whose next/previous links carry ONLY the safe
    pagination parameters (page, page_size) plus, from Phase 2C-C, the single
    already-validated target filter (?mpa= / ?ordinance=) of the request.

    DRF's default links copy every incoming query parameter. Research links are
    rebuilt from the bare path so credential-like or unrelated parameters are
    never echoed back into URLs that clients log, bookmark or share.
    """

    def __init__(self, extra_query=None):
        super().__init__()
        # Only values the view validated (see ResearchAPIView.research_filter_query).
        self.extra_query = dict(extra_query or {})

    def _link(self, page_number):
        url = self.request.build_absolute_uri(self.request.path)
        for name, value in sorted(self.extra_query.items()):
            url = replace_query_param(url, name, value)
        if page_number != 1:
            url = replace_query_param(url, self.page_query_param, page_number)
        if self.request.query_params.get(self.page_size_query_param) is not None:
            # Already validated by get_page_size(); emit the normalized value.
            url = replace_query_param(
                url, self.page_size_query_param, self.get_page_size(self.request)
            )
        return url

    def get_next_link(self):
        return self._link(self.page.next_page_number()) if self.page.has_next() else None

    def get_previous_link(self):
        return (
            self._link(self.page.previous_page_number())
            if self.page.has_previous()
            else None
        )
