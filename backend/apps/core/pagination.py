from rest_framework.exceptions import ValidationError
from rest_framework.pagination import PageNumberPagination


class OperationalPageNumberPagination(PageNumberPagination):
    page_size = 25
    page_size_query_param = "page_size"
    max_page_size = 100

    def get_page_size(self, request):
        value = request.query_params.get(self.page_size_query_param)
        if value is None:
            return self.page_size
        if (
            not value
            or len(value) > 10
            or not value.isascii()
            or not value.isdecimal()
        ):
            raise ValidationError(
                {"page_size": "Use a positive integer no greater than 100."}
            )
        page_size = int(value)
        if page_size < 1:
            raise ValidationError(
                {"page_size": "Use a positive integer no greater than 100."}
            )
        return min(page_size, self.max_page_size)
