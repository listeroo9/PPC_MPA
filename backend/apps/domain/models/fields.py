from decimal import Decimal

from django.db import models


class UnboundedNumericField(models.Field):
    description = "Unbounded PostgreSQL numeric"

    def db_type(self, connection):
        return "numeric"

    def get_internal_type(self):
        return "DecimalField"

    def to_python(self, value):
        if value is None or isinstance(value, Decimal):
            return value
        return Decimal(value)

    def get_prep_value(self, value):
        value = super().get_prep_value(value)
        if value is None or isinstance(value, Decimal):
            return value
        return Decimal(value)
