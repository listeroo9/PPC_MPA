import json
from django.apps import apps
out = {}
for m in apps.get_models():
    if m._meta.app_label not in ("domain", "identity", "research", "api", "core"):
        continue
    fields = []
    for f in m._meta.concrete_fields:
        d = {"name": f.name, "column": f.column, "type": f.get_internal_type(), "null": f.null, "pk": f.primary_key, "unique": f.unique}
        if f.is_relation:
            d["fk"] = f.related_model._meta.db_table
            d["to_col"] = f.target_field.column
            d["on_delete"] = getattr(f.remote_field.on_delete, "__name__", str(f.remote_field.on_delete))
            d["one_to_one"] = f.one_to_one
        fields.append(d)
    out[m._meta.db_table] = {"model": m.__name__, "app": m._meta.app_label, "managed": m._meta.managed, "fields": fields}
print(json.dumps(out, indent=0))
