"""Static contract tests for backend/Dockerfile and backend/.dockerignore (no Docker, no network).

They check the properties the deployment depends on WITHOUT building the image, so they prove nothing about runtime behaviour: the
image remains unbuilt until a Docker-capable machine or Render builds it. They guard against regressions in: the non-root user,
Render Shell/SSH compatibility for Docker images, the Gunicorn start command, and secrets/development artifacts in the image.
"""

import re
from pathlib import Path

from django.conf import settings
from django.test import SimpleTestCase

BACKEND = Path(settings.BASE_DIR)


def instructions(text):
    """Dockerfile instructions with line continuations joined and comments dropped."""
    joined = re.sub(r"\\\r?\n", " ", text)
    return [line.strip() for line in joined.splitlines() if line.strip() and not line.strip().startswith("#")]


class DockerfileContractTests(SimpleTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.raw = (BACKEND / "Dockerfile").read_text(encoding="utf-8")
        cls.lines = instructions(cls.raw)

    def test_base_image_and_geodjango_libraries(self):
        self.assertEqual(self.lines[0], "FROM python:3.13-slim-bookworm")
        apt = " ".join(line for line in self.lines if "apt-get install" in line)
        for package in ("libgdal32", "libgeos-c1v5", "libproj25"):
            self.assertIn(package, apt)
        self.assertIn("--no-install-recommends", apt)

    def test_runs_as_a_non_root_user_created_for_render_shell_access(self):
        user_lines = [line for line in self.lines if line.startswith("USER ")]
        self.assertEqual(user_lines, ["USER app"])  # last USER is non-root and there is no switch back to root
        create = next(line for line in self.lines if "useradd" in line)
        self.assertIn("--uid 10001", create)
        self.assertNotRegex(create, r"--uid 0\b")
        # Render requires shell access for a non-root user: a real home directory and an interactive login shell.
        self.assertIn("--create-home", create)
        self.assertIn("--home-dir /home/app", create)
        self.assertIn("--shell /bin/bash", create)
        self.assertNotIn("nologin", create)
        self.assertNotIn("--no-create-home", create)

    def test_home_ssh_directory_is_private_and_owned_by_the_runtime_user(self):
        install = next(line for line in self.lines if "/home/app/.ssh" in line)
        self.assertIn("install -d -m 0700 -o app -g app /home/app/.ssh", install)
        # It is created before the unprivileged user takes over and holds no key or credential.
        self.assertLess(self.lines.index(install), self.lines.index("USER app"))
        for line in self.lines:
            self.assertNotIn("authorized_keys", line)
            self.assertNotIn("ssh-keygen", line)

    def test_image_runs_no_ssh_server_and_exposes_no_port_22(self):
        text = "\n".join(self.lines).lower()
        for forbidden in ("openssh-server", "sshd", "service ssh", "expose 22"):
            self.assertNotIn(forbidden, text)
        self.assertFalse([line for line in self.lines if line.startswith("EXPOSE")])

    def test_start_command_is_the_documented_gunicorn_command(self):
        self.assertEqual(
            self.lines[-1],
            'CMD ["gunicorn", "config.wsgi:application", "--config", "config/gunicorn_conf.py"]',
        )
        self.assertFalse([line for line in self.lines if line.startswith("ENTRYPOINT")])
        # Nothing destructive or automatic happens at start-up or build time.
        for forbidden in ("migrate", "psql", "create_first_admin", "bootstrap_protected_authority", "loaddata", "seed_", "flush"):
            self.assertNotIn(forbidden, "\n".join(self.lines))

    def test_no_secrets_or_development_settings_are_baked_in(self):
        env_lines = [line for line in self.lines if line.startswith(("ENV ", "ARG "))]
        joined = " ".join(env_lines).upper()
        for name in ("SECRET", "PASSWORD", "TOKEN", "KEY", "DATABASE_URL", "CACHE_URL", "EMAIL_", "DJANGO_DEBUG", "ALLOWED_HOSTS"):
            self.assertNotIn(name, joined, name)
        copies = [line for line in self.lines if line.startswith(("COPY", "ADD"))]
        self.assertEqual(copies, ["COPY requirements.txt .", "COPY --chown=app:app . ."])  # nothing outside the backend/ context

    def test_the_build_fails_if_gdal_or_geos_cannot_load(self):
        check = next(line for line in self.lines if "gdal_version" in line)
        self.assertTrue(check.startswith("RUN python -c"))
        self.assertIn("geos_version", check)
        self.assertLess(self.lines.index(check), self.lines.index("USER app"))


class DockerignoreContractTests(SimpleTestCase):
    def test_secrets_local_state_and_artifacts_are_excluded(self):
        ignored = {line.strip() for line in (BACKEND / ".dockerignore").read_text(encoding="utf-8").splitlines() if line.strip() and not line.startswith("#")}
        for required in (".env", ".env.*", ".venv/", "**/__pycache__/", "*.sql", "*.dump", "*.bak", "*.sqlite3", "*.log", ".git/"):
            self.assertIn(required, ignored, required)
        self.assertIn("!.env.example", ignored)  # the only env file allowed through is the placeholder template
