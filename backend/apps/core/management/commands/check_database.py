from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError, connection


class Command(BaseCommand):
    help = "Read-only check for PostGIS and the existing MPA domain table."

    def handle(self, *args, **options):
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT PostGIS_Version(), to_regclass('public.mpas') IS NOT NULL"
                )
                postgis_version, mpa_table_exists = cursor.fetchone()
                if not mpa_table_exists:
                    raise CommandError(
                        "Connected to PostgreSQL, but the authoritative public.mpas table is missing."
                    )
                cursor.execute("SELECT count(*) FROM public.mpas")
                mpa_count = cursor.fetchone()[0]
        except DatabaseError as exc:
            raise CommandError(
                "Could not verify PostgreSQL/PostGIS and public.mpas. "
                "Check the configured DB_* variables and database installation."
            ) from exc

        self.stdout.write(self.style.SUCCESS("Database connection: OK"))
        self.stdout.write(f"PostGIS: {postgis_version.split()[0]}")
        self.stdout.write(f"Authoritative public.mpas rows: {mpa_count}")
