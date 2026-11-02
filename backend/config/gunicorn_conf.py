import os

from apps.core.runtime_config import build_gunicorn_config

globals().update(build_gunicorn_config(os.environ))
