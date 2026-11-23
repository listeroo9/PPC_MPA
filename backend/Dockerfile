# PPC MPA API: Render Docker web service image (GeoDjango + Gunicorn).
# Build context is this directory (backend/). See "Docker image on Render" in README.md.
#
# Python 3.13 matches backend/README.md and requirements.txt. Debian 12 (bookworm) provides GDAL 3.6, GEOS 3.11
# and PROJ 9.1, all within the ranges Django 5.2 supports. Only runtime libraries are installed (no compiler):
# every Python dependency ships a prebuilt manylinux wheel, and psycopg[binary] bundles its own libpq.
FROM python:3.13-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# GeoDjango system libraries: libgdal32 (GDAL), libgeos-c1v5 (GEOS C API), libproj25 (PROJ).
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgdal32 libgeos-c1v5 libproj25 \
    && rm -rf /var/lib/apt/lists/*

# Unprivileged runtime user. Render supplies PORT (normally 10000), which is above 1024.
# Render's Shell/SSH support for Docker images (https://render.com/docs/ssh, "Docker-specific configuration") requires that the
# running non-root user has shell access and a ~/.ssh directory with mode 0700. So the user gets a real home directory, a login
# shell (not nologin) and an empty ~/.ssh owned by it. The image runs NO SSH server and exposes no port 22 (Render provides the SSH
# transport), and no key, password or other secret is created here.
RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --create-home --home-dir /home/app --shell /bin/bash app \
    && install -d -m 0700 -o app -g app /home/app/.ssh

WORKDIR /app

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY --chown=app:app . .

# Fail the BUILD if GeoDjango cannot load GDAL and GEOS. settings.configure() uses no project settings, secrets or database.
RUN python -c "import django.conf as c; c.settings.configure(); from django.contrib.gis import gdal, geos; print('GDAL', gdal.gdal_version().decode(), '| GEOS', geos.geos_version().decode())"

USER app

# Render injects PORT and the application configuration at runtime; nothing secret is set here. DJANGO_DEBUG is deliberately unset
# (production mode). The start command is the one documented in README.md; Render's "Docker Command" may be left empty.
CMD ["gunicorn", "config.wsgi:application", "--config", "config/gunicorn_conf.py"]
