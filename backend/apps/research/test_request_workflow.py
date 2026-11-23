"""Phase 2C-D: item-based requests, catalog, partial approval, Admin matching, claim
preview / accept / decline, status lookup, direct issue, rotation and item revocation.

Builds on the Phase 2C-C fixture world (MPAs A, B, C — each public and eligible for
every dataset — and ordinances X, Y, Z linked to them). Isolated `test_` DB only.
"""

import copy
import json
import re
import uuid
from datetime import timedelta

from django.conf import settings
from django.core import mail
from django.core.cache import cache
from django.db import IntegrityError, connection, transaction
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.api.system_settings import DEFAULT_SYSTEM_SETTINGS, SYSTEM_SETTINGS_KEY
from apps.domain.models import (
    AuditLog,
    Mpa,
    Notification,
    ResearchAccessGrant,
    ResearchAccessGrantItem,
    ResearchAccessGrantItemTarget,
    ResearchAccessRequest,
    ResearchAccessRequestItem,
    ResearchApiClaim,
    ResearchApiClient,
    SystemSetting,
)
from apps.identity.services import issue_login_tokens

from .test_target_enforcement import BASE, LIST_URLS, TargetFixtures

PUBLIC = "/api/v1/public/research-access/"
ADMIN = "/api/v1/admin/research-access-requests/"
CLIENTS = "/api/v1/admin/research-api-clients/"
CLAIM_LINK = re.compile(r"#(ppcc_[0-9a-f]{12}_[A-Za-z0-9_-]{43})")
HMAC_KEY = "research-target-enforcement-tests-hmac-key"

def forged(secret):
    """Same shape, guaranteed different last character (a plain `+ "A"` equals the real secret 1 time in 64)."""
    return secret[:-1] + ("B" if secret.endswith("A") else "A")


_RATES = dict(settings.REST_FRAMEWORK)
_RATES["DEFAULT_THROTTLE_RATES"] = {
    **_RATES["DEFAULT_THROTTLE_RATES"],
    **{scope: "10000/hour" for scope in (
        "research_request_submit", "research_claim_redeem", "research_claim_preview",
        "research_request_status", "research_catalog",
    )},
}


@override_settings(
    RESEARCH_API_TOKEN_HMAC_KEY=HMAC_KEY,
    FRONTEND_BASE_URL="https://app.example.invalid",
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    REST_FRAMEWORK=_RATES,
)
class WorkflowFixtures(TargetFixtures):
    def setUp(self):
        super().setUp()
        mail.outbox.clear()
        self.anon = APIClient()
        self.admin_api = self.client_for(self.admin)
        self.staff_api = self.client_for(self.staff)
        now = timezone.now()
        # Research-eligible (active) but NOT on the public map (no boundary at all).
        self.hidden = Mpa.objects.create(
            mpa_id=uuid.uuid4(), name="Hidden MPA", mpa_type="marine reserve", status="active",
            created_by=self.admin, created_at=now, updated_at=now,
        )

    def client_for(self, user):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {issue_login_tokens(user)['access']}")
        return api

    def set_catalog(self, **values):
        current = SystemSetting.objects.filter(setting_key=SYSTEM_SETTINGS_KEY).first()
        payload = copy.deepcopy(DEFAULT_SYSTEM_SETTINGS)
        if current is not None and isinstance(current.setting_value, dict):
            payload.update(copy.deepcopy(current.setting_value))
        for dotted, value in values.items():
            section, key = dotted.split("__")
            payload.setdefault(section, {})[key] = value
        SystemSetting.objects.update_or_create(
            setting_key=SYSTEM_SETTINGS_KEY, defaults={"setting_value": payload, "updated_at": timezone.now()}
        )
        cache.clear()

    def mid(self, name):
        return str(self.mpas[name].mpa_id)

    def oid(self, name):
        return str(self.ordinances[name].ordinance_id)

    def submit(self, items=None, expect=201, **extra):
        body = {
            "requester_name": "Dr. Reef", "requester_email": "reef@example.invalid", "organization": "PSU",
            "purpose": "Comparative study (PURPOSE-MARKER)", **extra,
        }
        if items is not None:
            body["items"] = items
        response = self.anon.post(f"{PUBLIC}requests/", body, format="json")
        self.assertEqual(response.status_code, expect, response.content)
        return response

    def submitted(self, items, **extra):
        body = self.submit(items, **extra).json()
        return ResearchAccessRequest.objects.get(pk=body["reference"]), body

    def item_ids(self, request):
        return {item.scope: str(item.request_item_id) for item in ResearchAccessRequestItem.objects.filter(request=request)}

    def approve(self, request, items, expect=200, **extra):
        response = self.admin_api.post(f"{ADMIN}{request.pk}/approve/", {"items": items, **extra}, format="json")
        self.assertEqual(response.status_code, expect, response.content)
        return response

    def claim_secret(self):
        return CLAIM_LINK.search(mail.outbox[-1].body).group(1)

    def public_post(self, path, body):
        return self.anon.post(f"{PUBLIC}{path}", body, format="json")


# ----------------------------------------------------------------- submission
class SubmissionTests(WorkflowFixtures):
    def test_selected_assisted_and_all_items_are_stored_per_dataset(self):
        request, body = self.submitted([
            {"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A")]},
            {"scope": "ecosystems:read", "target_mode": "selected", "target_ids": [self.mid("A"), self.mid("B")]},
            {"scope": "ordinances:read", "target_mode": "assisted", "description": "  The ordinance that created reserve A  "},
            {"scope": "incident-stats:read", "target_mode": "all"},
        ], requested_token_lifetime_days=7)
        self.assertEqual(request.requested_scopes, ["ecosystems:read", "incident-stats:read", "mpas:read", "ordinances:read"])
        self.assertEqual(request.requested_token_lifetime_days, 7)
        items = {item.scope: item for item in ResearchAccessRequestItem.objects.filter(request=request).prefetch_related("targets")}
        self.assertEqual({s: i.target_mode for s, i in items.items()}, {
            "mpas:read": "selected", "ecosystems:read": "selected", "ordinances:read": "assisted", "incident-stats:read": "all",
        })
        self.assertEqual({t.target_id for t in items["ecosystems:read"].targets.all()}, {self.mpas["A"].mpa_id, self.mpas["B"].mpa_id})
        self.assertEqual(items["ordinances:read"].assisted_description, "The ordinance that created reserve A")
        self.assertEqual(items["ordinances:read"].targets.count(), 0)  # a description grants nothing
        self.assertTrue(all(t.origin == "researcher" for i in items.values() for t in i.targets.all()))
        self.assertFalse(ResearchAccessGrant.objects.filter(request=request).exists())
        # Assisted requests may also carry the researcher's own picks.
        request, _ = self.submitted([{"scope": "spatial:read", "target_mode": "assisted",
                                      "description": "A and the reef next to it", "target_ids": [self.mid("A")]}])
        self.assertEqual(ResearchAccessRequestItem.objects.get(request=request).targets.get().origin, "researcher")

    def test_invalid_payloads_are_rejected_atomically_without_naming_records(self):
        archived = self.make_mpa("Archived")
        Mpa.objects.filter(pk=archived.pk).update(status="archived", archived_at=timezone.now(), archived_by=self.admin, archive_reason="x")
        before = ResearchAccessRequest.objects.count()
        bad = [
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": []}],
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A"), self.mid("A")]}],
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": [str(uuid.uuid4())]}],
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": [str(archived.mpa_id)]}],
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": [str(self.hidden.mpa_id)]}],  # not public
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": ["not-a-uuid"]}],
            [{"scope": "ordinances:read", "target_mode": "selected", "target_ids": [self.oid("X")]}],  # listing off
            [{"scope": "mpas:read", "target_mode": "all", "target_ids": [self.mid("A")]}],
            [{"scope": "mpas:read", "target_mode": "assisted"}],
            [{"scope": "mpas:read", "target_mode": "assisted", "description": "x" * 1001}],
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A")], "description": "no"}],
            [{"scope": "mpas:read", "target_mode": "all"}, {"scope": "mpas:read", "target_mode": "all"}],
            [{"scope": "mpas:read", "target_mode": "everything"}],
            [{"scope": "incidents:read", "target_mode": "all"}],
            [{"scope": "mpas:read", "target_mode": "all", "extra": 1}],
            [{"scope": "mpas:read", "target_mode": "all"}, {"scope": "spatial:read", "target_mode": "selected", "target_ids": [str(uuid.uuid4())]}],
            [],
        ]
        for items in bad:
            with self.subTest(items=items):
                response = self.submit(items, expect=400)
                for item in items:
                    for value in item.get("target_ids", []):
                        if len(value) == 36:
                            self.assertNotIn(value, response.content.decode())
        self.assertEqual(ResearchAccessRequest.objects.count(), before)
        ordinance = self.submit([{"scope": "ordinances:read", "target_mode": "selected", "target_ids": [self.oid("X")]}], expect=400)
        self.assertIn("assisted", ordinance.json()["detail"])
        self.submit([{"scope": "mpas:read", "target_mode": "all"}], expect=400, requested_scopes=["mpas:read"])  # both formats
        self.submit([{"scope": "mpas:read", "target_mode": "all"}], expect=400, requested_token_lifetime_days=5)

    @override_settings(RESEARCH_MAX_TARGETS_PER_ITEM=2)
    def test_target_limits(self):
        self.submit([{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid(n) for n in "ABC"]}], expect=400)
        self.submit([{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid(n) for n in "AB"]}])

    def test_legacy_scope_payload_still_means_all_items(self):
        response = self.anon.post(f"{PUBLIC}requests/", {
            "requester_name": "Legacy", "requester_email": "l@example.invalid", "purpose": "p",
            "requested_scopes": ["spatial:read", "mpas:read"],
        }, format="json")
        self.assertEqual(response.status_code, 201)
        request = ResearchAccessRequest.objects.get(pk=response.json()["reference"])
        self.assertEqual(set(ResearchAccessRequestItem.objects.filter(request=request).values_list("scope", "target_mode")),
                         {("mpas:read", "all"), ("spatial:read", "all")})


# ----------------------------------------------------------------- catalog
class CatalogTests(WorkflowFixtures):
    def test_definitions_and_public_mpa_listing(self):
        definitions = self.anon.get(f"{PUBLIC}catalog/")
        self.assertEqual(definitions.status_code, 200)
        by_scope = {d["scope"]: d for d in definitions.json()["datasets"]}
        self.assertTrue(by_scope["mpas:read"]["direct_selection"])
        self.assertFalse(by_scope["ordinances:read"]["direct_selection"])  # default: ordinance identities not public
        self.assertEqual(by_scope["ordinances:read"]["target_modes"], ["assisted", "all"])
        body = self.anon.get(f"{PUBLIC}catalog/?dataset=ecosystems:read").json()
        self.assertEqual({row["id"] for row in body["results"]}, {self.mid(n) for n in "ABC"})
        self.assertNotIn(str(self.hidden.mpa_id), json.dumps(body))  # research-eligible but unpublished
        self.assertEqual(set(body), {"dataset", "target_kind", "results", "next", "previous"})  # no counts
        self.assertEqual(set(body["results"][0]), {"id", "name", "mpa_type", "barangay"})
        searched = self.anon.get(f"{PUBLIC}catalog/?dataset=mpas:read&search=mpa b").json()["results"]
        self.assertEqual([row["id"] for row in searched], [self.mid("B")])
        self.assertEqual(self.anon.get(f"{PUBLIC}catalog/?dataset=nope").status_code, 400)
        self.assertEqual(self.anon.get(f"{PUBLIC}catalog/?dataset=mpas:read&search={'x' * 101}").status_code, 400)
        self.assertEqual(self.anon.post(f"{PUBLIC}catalog/", {}).status_code, 405)

    def test_ordinance_listing_needs_both_explicit_switches(self):
        self.assertEqual(self.anon.get(f"{PUBLIC}catalog/?dataset=ordinances:read").status_code, 404)
        self.set_catalog(researchCatalog__listOrdinances=True)
        rows = self.anon.get(f"{PUBLIC}catalog/?dataset=ordinances:read").json()["results"]
        self.assertEqual({row["id"] for row in rows}, {self.oid(n) for n in "XYZ"})
        self.assertEqual(set(rows[0]), {"id", "ordinance_number", "title"})  # identity only
        self.set_catalog(publicMap__showOrdinanceInformation=False)
        self.assertEqual(self.anon.get(f"{PUBLIC}catalog/?dataset=ordinances:read").status_code, 404)

    def test_disabled_catalog_or_listing_fails_closed(self):
        self.set_catalog(researchCatalog__listMpas=False)
        self.assertEqual(self.anon.get(f"{PUBLIC}catalog/?dataset=mpas:read").status_code, 404)
        self.submit([{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A")]}], expect=400)
        self.submit([{"scope": "mpas:read", "target_mode": "assisted", "description": "Reserve A"}])  # still possible
        self.set_catalog(researchCatalog__enabled=False)
        self.assertEqual(self.anon.get(f"{PUBLIC}catalog/").status_code, 404)
        self.set_catalog(researchCatalog__enabled=True, researchCatalog__listMpas=True, publicMap__showMpaInformation=False)
        self.assertEqual(self.anon.get(f"{PUBLIC}catalog/?dataset=mpas:read").status_code, 404)

    def test_catalog_settings_validation_and_preservation(self):
        settings_url = "/api/v1/system-settings/"
        current = self.admin_api.get(settings_url).json()
        self.assertEqual(current["researchCatalog"], {"enabled": True, "listMpas": True, "listOrdinances": False})
        self.assertEqual(self.admin_api.patch(settings_url, {"researchCatalog": {"listOrdinances": "yes"}}, format="json").status_code, 400)
        self.assertEqual(self.admin_api.patch(settings_url, {"researchCatalog": {"surprise": True}}, format="json").status_code, 400)
        self.assertEqual(self.admin_api.patch(settings_url, {"researchCatalog": {"listOrdinances": True}}, format="json").status_code, 200)
        self.assertEqual(self.admin_api.patch(settings_url, {"publicMap": {"showEcosystemLayer": False}}, format="json").status_code, 200)
        self.assertTrue(self.admin_api.get(settings_url).json()["researchCatalog"]["listOrdinances"])  # kept
        self.assertNotIn("researchCatalog", self.anon.get("/api/v1/system-settings/public/").json())
        self.assertTrue(AuditLog.objects.filter(action="system_settings_updated", metadata__changed_settings__contains=["researchCatalog.listOrdinances"]).exists())


class AdminTargetSearchTests(WorkflowFixtures):
    def test_admin_search_uses_research_eligibility_and_relationships(self):
        url = "/api/v1/admin/research-targets/"
        self.assertEqual(self.anon.get(f"{url}?dataset=mpas:read").status_code, 401)
        self.assertEqual(self.staff_api.get(f"{url}?dataset=mpas:read").status_code, 403)
        names = {row["name"] for row in self.admin_api.get(f"{url}?dataset=mpas:read").json()["results"]}
        self.assertIn("Hidden MPA", names)  # Admins may grant unpublished-but-eligible MPAs
        linked = self.admin_api.get(f"{url}?dataset=ordinances:read&linked_mpa={self.mid('B')}").json()["results"]
        self.assertEqual([row["id"] for row in linked], [self.oid("Y")])
        self.assertEqual(linked[0]["linked_mpa_ids"], [self.mid("B")])
        self.assertEqual(self.admin_api.get(f"{url}?dataset=mpas:read&linked_mpa={self.mid('B')}").status_code, 400)
        self.assertEqual(self.admin_api.get(url).status_code, 400)


# ----------------------------------------------------------------- approval
class ApprovalTests(WorkflowFixtures):
    def mixed_request(self):
        return self.submitted([
            {"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A"), self.mid("B")]},
            {"scope": "ecosystems:read", "target_mode": "all"},
            {"scope": "ordinances:read", "target_mode": "assisted", "description": "The ordinance that created reserve A"},
            {"scope": "spatial:read", "target_mode": "all"},
        ])[0]

    def test_partial_approval_with_narrowing_and_admin_matching(self):
        request = self.mixed_request()
        ids = self.item_ids(request)
        self.approve(request, [
            {"request_item_id": ids["mpas:read"], "decision": "approved", "target_ids": [self.mid("A")]},
            {"request_item_id": ids["ecosystems:read"], "decision": "approved", "target_mode": "selected", "target_ids": [self.mid("B")]},
            {"request_item_id": ids["ordinances:read"], "decision": "approved", "matched_target_ids": [self.oid("X")],
             "resolution_note": "Matched by MPA A's establishing ordinance"},
            {"request_item_id": ids["spatial:read"], "decision": "rejected"},
        ], token_lifetime_days=7)
        request.refresh_from_db()
        self.assertEqual((request.status, request.granted_scopes), ("approved", ["ecosystems:read", "mpas:read", "ordinances:read"]))
        grant = ResearchAccessGrant.objects.get(request=request)
        self.assertEqual(grant.researcher_confirmation, "pending")
        targets = {
            (t.grant_item.scope, t.target_id, t.origin)
            for t in ResearchAccessGrantItemTarget.objects.filter(grant_item__grant=grant).select_related("grant_item")
        }
        self.assertEqual(targets, {
            ("mpas:read", self.mpas["A"].mpa_id, "researcher"),
            ("ecosystems:read", self.mpas["B"].mpa_id, "admin_narrowed_all"),
            ("ordinances:read", self.ordinances["X"].ordinance_id, "admin_resolution"),
        })
        matched = ResearchAccessRequestItem.objects.get(pk=ids["ordinances:read"])
        self.assertEqual(matched.resolution_note, "Matched by MPA A's establishing ordinance")
        self.assertEqual(matched.targets.get().resolved_by_id, self.admin.pk)
        actions = set(AuditLog.objects.filter(module="Research API Access").values_list("action", flat=True))
        self.assertTrue({"research_grant_created", "research_access_request_partially_approved", "research_access_targets_matched"} <= actions)
        blob = json.dumps(list(AuditLog.objects.filter(module="Research API Access").values_list("metadata", flat=True)))
        for secret_or_private in ("ppcc_", "ppcs_", "ppcr_", "created reserve A", "establishing ordinance", self.oid("X")):
            self.assertNotIn(secret_or_private, blob)
        self.assertIn("matched", mail.outbox[-1].body)  # email explains the confirmation step
        # The approved grant is frozen: nothing can be appended after approval, even before any claim is redeemed.
        item = ResearchAccessGrantItem.objects.get(grant=grant, scope="mpas:read")
        with self.assertRaises(IntegrityError), transaction.atomic():
            ResearchAccessGrantItemTarget.objects.create(
                grant_item_target_id=uuid.uuid4(), grant_item=item, target_kind="mpa", mpa=self.mpas["B"],
                origin="researcher", source_request_target=ResearchAccessRequestItem.objects.get(pk=ids["mpas:read"]).targets.get(mpa=self.mpas["B"]),
                created_at=timezone.now(),
            )
        # A second approval is a conflict (the request is no longer pending).
        self.approve(request, [], expect=409)

    def test_approval_never_widens(self):
        request = self.mixed_request()
        ids = self.item_ids(request)
        ok = {"ecosystems:read": {"decision": "approved"}, "spatial:read": {"decision": "rejected"},
              "ordinances:read": {"decision": "rejected"}, "mpas:read": {"decision": "approved"}}

        def body(**changes):
            merged = {scope: dict(value) for scope, value in ok.items()}
            for scope, value in changes.items():
                merged[scope] = value
            return [{"request_item_id": ids[scope], **value} for scope, value in merged.items()]

        bad = [
            body(**{"mpas:read": {"decision": "approved", "target_ids": [self.mid("C")]}}),           # not requested
            body(**{"mpas:read": {"decision": "approved", "target_mode": "all"}}),                     # selected -> all
            body(**{"mpas:read": {"decision": "approved", "target_ids": []}}),                         # nothing kept
            body(**{"mpas:read": {"decision": "approved", "matched_target_ids": [self.mid("C")], "resolution_note": "n"}}),
            body(**{"ordinances:read": {"decision": "approved", "target_mode": "all"}}),               # assisted -> all
            body(**{"ordinances:read": {"decision": "approved"}}),                                     # assisted, nothing
            body(**{"ordinances:read": {"decision": "approved", "matched_target_ids": [self.oid("X")]}}),  # no note
            body(**{"ordinances:read": {"decision": "approved", "matched_target_ids": [str(uuid.uuid4())], "resolution_note": "n"}}),
            body(**{"ecosystems:read": {"decision": "approved", "target_mode": "selected", "target_ids": [str(uuid.uuid4())]}}),
            body(**{"spatial:read": {"decision": "maybe"}}),
            [{"request_item_id": ids["mpas:read"], "decision": "approved"}],                          # undecided items
            [{"request_item_id": str(uuid.uuid4()), "decision": "approved"}],
            [{"request_item_id": ids[scope], "decision": "rejected"} for scope in ids],                # nothing approved
        ]
        for items in bad:
            with self.subTest(items=items):
                self.approve(request, items, expect=400)
        self.approve(request, body(), expect=400, granted_scopes=["mpas:read"])  # both formats
        self.assertEqual(ResearchAccessRequest.objects.get(pk=request.pk).status, "pending")
        self.assertFalse(ResearchAccessGrant.objects.filter(request=request).exists())
        self.assertEqual(self.staff_api.post(f"{ADMIN}{request.pk}/approve/", {"items": body()}, format="json").status_code, 403)

    def test_legacy_approval_payload_still_works_and_refuses_unmatched_assisted(self):
        request = self.mixed_request()
        response = self.admin_api.post(f"{ADMIN}{request.pk}/approve/", {"granted_scopes": ["ordinances:read"]}, format="json")
        self.assertEqual(response.status_code, 400)
        response = self.admin_api.post(f"{ADMIN}{request.pk}/approve/", {"granted_scopes": ["mpas:read", "ecosystems:read"]}, format="json")
        self.assertEqual(response.status_code, 200, response.content)
        grant = ResearchAccessGrant.objects.get(request=request)
        self.assertEqual(sorted(grant.items.values_list("scope", "target_mode")), [("ecosystems:read", "all"), ("mpas:read", "selected")])
        self.assertEqual(grant.items.get(scope="mpas:read").targets.count(), 2)  # approved exactly as requested
        payload = self.admin_api.get(f"{ADMIN}{request.pk}/").json()
        self.assertEqual({item["scope"] for item in payload["items"]}, {"mpas:read", "ecosystems:read", "ordinances:read", "spatial:read"})
        self.assertEqual(payload["grant"]["researcher_confirmation"], "not_required")
        self.assertNotIn("status_hash", json.dumps(payload))
        self.assertNotIn("status_prefix", json.dumps(payload))


# ----------------------------------------------------------------- claim flow
class ClaimConfirmationTests(WorkflowFixtures):
    def approved_with_match(self):
        request, body = self.submitted([
            {"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A")]},
            {"scope": "ordinances:read", "target_mode": "assisted", "description": "Ordinance for reserve B"},
        ])
        ids = self.item_ids(request)
        self.approve(request, [
            {"request_item_id": ids["mpas:read"], "decision": "approved"},
            {"request_item_id": ids["ordinances:read"], "decision": "approved", "matched_target_ids": [self.oid("Y")],
             "resolution_note": "Linked to reserve B"},
        ])
        return request, body, self.claim_secret()

    def test_preview_accept_and_use(self):
        request, status_body, secret = self.approved_with_match()
        preview = self.public_post("claims/preview/", {"claim": secret})
        self.assertEqual(preview.status_code, 200, preview.content)
        data = preview.json()
        self.assertTrue(data["confirmation_required"])
        sources = {(d["scope"], t["label"], t["source"]) for d in data["datasets"] for t in d["targets"]}
        self.assertEqual(sources, {("mpas:read", "MPA A", "selected_by_you"), ("ordinances:read", "ORD-Y — Ordinance Y", "matched_by_admin")})
        self.assertEqual(preview["Cache-Control"], "no-store")
        self.assertIsNone(ResearchApiClaim.objects.get(request=request).claimed_at)  # preview redeems nothing

        refused = self.public_post("claims/redeem/", {"claim": secret})
        self.assertEqual((refused.status_code, refused.json()["code"]), (400, "confirmation_required"))
        self.assertEqual(ResearchApiClient.objects.filter(grant__request=request).count(), 0)
        self.assertEqual(self.public_post("claims/redeem/", {"claim": secret, "accept_matched_targets": "yes"}).status_code, 400)

        redeemed = self.public_post("claims/redeem/", {"claim": secret, "accept_matched_targets": True})
        self.assertEqual(redeemed.status_code, 200, redeemed.content)
        grant = ResearchAccessGrant.objects.get(request=request)
        self.assertEqual(grant.researcher_confirmation, "accepted")
        token = redeemed.json()["credential"]
        ordinances = self.get(LIST_URLS["ordinances:read"], token).json()["results"]
        self.assertEqual([row["id"] for row in ordinances], [self.oid("Y")])
        self.assertEqual(self.mpa_ids_in("mpas:read", self.get(LIST_URLS["mpas:read"], token)), {self.mid("A")})
        self.assertEqual(self.public_post("claims/redeem/", {"claim": secret, "accept_matched_targets": True}).status_code, 400)  # one-time
        self.assertEqual(self.public_post("claims/preview/", {"claim": secret}).status_code, 400)
        self.assertTrue(AuditLog.objects.filter(action="research_access_matches_accepted", entity_id=grant.pk).exists())

    def test_decline_revokes_and_blocks_every_later_path(self):
        request, status_body, secret = self.approved_with_match()
        declined = self.public_post("claims/decline/", {"claim": secret})
        self.assertEqual(declined.status_code, 200, declined.content)
        grant = ResearchAccessGrant.objects.get(request=request)
        self.assertEqual(grant.researcher_confirmation, "declined")
        self.assertIsNotNone(grant.revoked_at)
        self.assertIsNotNone(ResearchApiClaim.objects.get(request=request).invalidated_at)
        for path, body in (("claims/redeem/", {"claim": secret, "accept_matched_targets": True}),
                           ("claims/preview/", {"claim": secret}), ("claims/decline/", {"claim": secret})):
            self.assertEqual(self.public_post(path, body).status_code, 400, path)
        self.assertEqual(self.admin_api.post(f"{ADMIN}{request.pk}/reissue-claim/", {}, format="json").status_code, 409)
        self.assertTrue(Notification.objects.filter(notification_type="research_access_matches_declined").exists())
        status = self.public_post("requests/status/", {"reference": status_body["reference"], "status_code": status_body["status_code"]}).json()
        self.assertEqual(status["confirmation"], "declined")
        self.assertIn("no longer available", status["next_step"])

    def test_claim_failures_are_generic_and_nothing_to_decline(self):
        request, _ = self.submitted([{"scope": "mpas:read", "target_mode": "all"}])
        self.approve(request, [{"request_item_id": self.item_ids(request)["mpas:read"], "decision": "approved"}])
        secret = self.claim_secret()
        self.assertFalse(self.public_post("claims/preview/", {"claim": secret}).json()["confirmation_required"])
        conflict = self.public_post("claims/decline/", {"claim": secret})
        self.assertEqual((conflict.status_code, conflict.json()["code"]), (409, "nothing_to_decline"))
        generic = {"detail": "Invalid or expired claim.", "code": "claim_invalid"}
        for body in ({"claim": forged(secret)}, {"claim": str(request.pk)}, {"reference": str(request.pk)}, {"claim": secret, "x": 1}, {}):
            for path in ("claims/preview/", "claims/redeem/", "claims/decline/"):
                with self.subTest(path=path, body=sorted(body)):
                    response = self.public_post(path, body)
                    self.assertEqual((response.status_code, response.json()), (400, generic))
        ResearchApiClaim.objects.filter(request=request).update(created_at=timezone.now() - timedelta(days=3), expires_at=timezone.now() - timedelta(days=1))
        self.assertEqual(self.public_post("claims/preview/", {"claim": secret}).json(), generic)
        self.assertEqual(self.public_post("claims/redeem/", {"claim": secret}).json(), generic)


# ----------------------------------------------------------------- status lookup
class StatusLookupTests(WorkflowFixtures):
    def test_status_is_private_generic_and_explains_next_steps(self):
        request, body = self.submitted([{"scope": "mpas:read", "target_mode": "all"}, {"scope": "spatial:read", "target_mode": "all"}])
        lookup = {"reference": body["reference"], "status_code": body["status_code"]}
        pending = self.public_post("requests/status/", lookup).json()
        self.assertEqual(pending["status"], "pending")
        self.assertEqual({i["decision"] for i in pending["items"]}, {"pending"})
        ids = self.item_ids(request)
        self.approve(request, [{"request_item_id": ids["mpas:read"], "decision": "approved"},
                               {"request_item_id": ids["spatial:read"], "decision": "rejected"}], admin_note="INTERNAL-NOTE")
        approved = self.public_post("requests/status/", lookup)
        self.assertEqual(approved.status_code, 200)
        data = approved.json()
        self.assertEqual({(i["scope"], i["decision"]) for i in data["items"]}, {("mpas:read", "approved"), ("spatial:read", "rejected")})
        self.assertEqual((data["confirmation"], data["claimed"]), ("not_required", False))
        text = approved.content.decode()
        for private in ("INTERNAL-NOTE", self.admin.display_name, self.admin.email, "ppcc_", "PURPOSE-MARKER"):
            self.assertNotIn(private, text)
        self.assertEqual(set(data), {"status", "submitted_at", "reviewed_at", "items", "confirmation", "claimed", "access", "next_step"})
        not_found = {"detail": "Not found."}
        other, other_body = self.submitted([{"scope": "mpas:read", "target_mode": "all"}])
        for bad in (
            {"reference": body["reference"], "status_code": other_body["status_code"]},   # someone else's code
            {"reference": str(uuid.uuid4()), "status_code": body["status_code"]},
            {"reference": body["reference"], "status_code": forged(body["status_code"])},
            {"reference": body["reference"]},
            {"reference": body["reference"], "status_code": body["status_code"], "more": 1},
        ):
            with self.subTest(bad=sorted(bad)):
                response = self.public_post("requests/status/", bad)
                self.assertEqual((response.status_code, response.json()), (404, not_found))
        self.assertNotEqual(ResearchAccessRequest.objects.get(pk=request.pk).status_hash, body["status_code"])


# ----------------------------------------------------------------- direct issue, rotation, revocation
class DirectIssueRotationRevocationTests(WorkflowFixtures):
    def issue_direct(self, items, expect=201):
        response = self.admin_api.post(CLIENTS, {
            "name": "Lab", "organization": "Uni", "contact_email": "lab@example.invalid", "purpose": "study", "items": items,
        }, format="json")
        self.assertEqual(response.status_code, expect, response.content)
        return response

    def test_direct_issue_with_selected_targets(self):
        response = self.issue_direct([
            {"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A"), str(self.hidden.mpa_id)]},
            {"scope": "ordinances:read", "target_mode": "all"},
        ]).json()
        self.assertEqual(sorted(response["client"]["scopes"]), ["mpas:read", "ordinances:read"])
        grant = response["client"]["grant"]
        self.assertIsNone(grant["request_id"])
        mpa_item = next(item for item in grant["items"] if item["scope"] == "mpas:read")
        self.assertEqual({t["origin"] for t in mpa_item["targets"]}, {"admin_issued"})
        token = response["credential"]
        self.assertEqual(self.mpa_ids_in("mpas:read", self.get(LIST_URLS["mpas:read"], token)), {self.mid("A"), str(self.hidden.mpa_id)})
        self.assertEqual(self.get(LIST_URLS["spatial:read"], token).status_code, 403)
        for bad in (
            [{"scope": "mpas:read", "target_mode": "assisted"}],
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": [str(uuid.uuid4())]}],
            [{"scope": "mpas:read", "target_mode": "selected", "target_ids": []}],
            [{"scope": "ordinances:read", "target_mode": "selected", "target_ids": [self.mid("A")]}],  # wrong kind
        ):
            self.issue_direct(bad, expect=400)
        both = self.admin_api.post(CLIENTS, {"name": "Lab", "organization": "Uni", "contact_email": "lab@example.invalid",
                                             "purpose": "s", "items": [{"scope": "mpas:read", "target_mode": "all"}],
                                             "scopes": ["mpas:read"]}, format="json")
        self.assertEqual(both.status_code, 400)

    def test_rotation_keeps_the_grant_and_revoked_grants_cannot_rotate(self):
        issued = self.issue_direct([{"scope": "ecosystems:read", "target_mode": "selected", "target_ids": [self.mid("B")]}]).json()
        client_id = issued["client"]["id"]
        rotated = self.admin_api.post(f"{CLIENTS}{client_id}/rotate/", {}, format="json")
        self.assertEqual(rotated.status_code, 201, rotated.content)  # existing rotate contract
        new = rotated.json()
        self.assertEqual(str(ResearchApiClient.objects.get(pk=new["client"]["id"]).grant_id), issued["client"]["grant"]["id"])
        self.assertEqual(self.mpa_ids_in("ecosystems:read", self.get(LIST_URLS["ecosystems:read"], new["credential"])), {self.mid("B")})
        ResearchAccessGrant.objects.filter(pk=issued["client"]["grant"]["id"]).update(
            revoked_at=timezone.now(), revoked_by=self.admin, revocation_reason="Ended")
        self.assertEqual(self.admin_api.post(f"{CLIENTS}{new['client']['id']}/rotate/", {}, format="json").status_code, 409)

    def test_grant_item_revocation(self):
        issued = self.issue_direct([{"scope": "mpas:read", "target_mode": "all"}, {"scope": "ecosystems:read", "target_mode": "all"}]).json()
        grant = issued["client"]["grant"]
        eco = next(item for item in grant["items"] if item["scope"] == "ecosystems:read")
        url = f"/api/v1/admin/research-grants/{grant['id']}/items/{eco['id']}/revoke/"
        self.assertEqual(self.staff_api.post(url, {"reason": "x"}, format="json").status_code, 403)
        self.assertEqual(self.admin_api.post(url, {}, format="json").status_code, 400)
        wrong = f"/api/v1/admin/research-grants/{uuid.uuid4()}/items/{eco['id']}/revoke/"
        self.assertEqual(self.admin_api.post(wrong, {"reason": "x"}, format="json").status_code, 404)
        done = self.admin_api.post(url, {"reason": "Out of study scope"}, format="json")
        self.assertEqual(done.status_code, 200, done.content)
        self.assertEqual(self.admin_api.post(url, {"reason": "again"}, format="json").status_code, 409)
        token = issued["credential"]
        self.assertEqual(self.get(LIST_URLS["ecosystems:read"], token).status_code, 403)
        self.assertEqual(self.get(LIST_URLS["mpas:read"], token).status_code, 200)
        item = ResearchAccessGrantItem.objects.get(pk=eco["id"])
        self.assertEqual(item.targets.count(), 0)  # an 'all' item; history row kept
        self.assertTrue(AuditLog.objects.filter(action="research_grant_item_revoked", metadata__grant_item_id=eco["id"]).exists())
        detail = self.admin_api.get(f"{CLIENTS}{issued['client']['id']}/").json()
        self.assertIsNotNone(next(i for i in detail["grant"]["items"] if i["scope"] == "ecosystems:read")["revoked_at"])
        self.assertNotIn("token_hash", json.dumps(detail))


# ----------------------------------------------------------------- query budget, audit, throttles
class AdminListAndAuditTests(WorkflowFixtures):
    def _approved_selected_request(self):
        request, _ = self.submitted([{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A"), self.mid("B")]}])
        self.approve(request, [{"request_item_id": self.item_ids(request)["mpas:read"], "decision": "approved"}])
        return request

    def test_admin_list_stays_bulk_and_detail_carries_items_and_grant(self):
        from django.test.utils import CaptureQueriesContext

        first = self._approved_selected_request()
        self.admin_api.get(ADMIN)  # warm-up

        def count():
            with CaptureQueriesContext(connection) as queries:
                response = self.admin_api.get(ADMIN)
            self.assertEqual(response.status_code, 200)
            return len(queries), response.json()["results"]

        small, rows = count()
        self.assertNotIn("items", rows[0])  # list pages stay light
        for _ in range(3):
            self._approved_selected_request()
        large, rows = count()
        self.assertEqual(len(rows), 4)
        self.assertEqual(small, large)
        detail = self.admin_api.get(f"{ADMIN}{first.pk}/").json()
        self.assertEqual(detail["items"][0]["scope"], "mpas:read")
        self.assertEqual(len(detail["grant"]["items"][0]["targets"]), 2)

    def test_direct_issue_records_grant_creation_without_record_ids(self):
        response = self.admin_api.post(CLIENTS, {
            "name": "Lab", "organization": "Uni", "contact_email": "lab@example.invalid", "purpose": "study",
            "items": [{"scope": "mpas:read", "target_mode": "selected", "target_ids": [self.mid("A")]}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.content)
        grant_id = response.json()["client"]["grant"]["id"]
        event = AuditLog.objects.get(action="research_grant_created", entity_id=grant_id)
        self.assertEqual(event.metadata["items"], [{"scope": "mpas:read", "granted_mode": "selected", "targets": 1}])
        blob = json.dumps(list(AuditLog.objects.filter(module="Research API Access").values_list("metadata", flat=True)))
        for forbidden in (self.mid("A"), "ppcr_", "ppcc_", "ppcs_"):
            self.assertNotIn(forbidden, blob)


_LOW = dict(settings.REST_FRAMEWORK)
_LOW["DEFAULT_THROTTLE_RATES"] = {
    **_LOW["DEFAULT_THROTTLE_RATES"],
    "research_request_submit": "10000/hour",
    "research_claim_redeem": "10000/hour",
    "research_claim_preview": "2/hour",
    "research_request_status": "2/hour",
    "research_catalog": "2/min",
}


@override_settings(REST_FRAMEWORK=_LOW)
class NewPublicThrottleTests(WorkflowFixtures):
    def test_status_preview_and_catalog_are_rate_limited_per_ip(self):
        cache.clear()
        _, body = self.submitted([{"scope": "mpas:read", "target_mode": "all"}])
        lookups = [self.public_post("requests/status/", {"reference": body["reference"], "status_code": "ppcs_guess"})
                   for _ in range(3)]
        self.assertEqual([r.status_code for r in lookups], [404, 404, 429])
        previews = [self.public_post("claims/preview/", {"claim": "ppcc_guess"}) for _ in range(3)]
        self.assertEqual([r.status_code for r in previews], [400, 400, 429])
        catalog = [self.anon.get(f"{PUBLIC}catalog/") for _ in range(3)]
        self.assertEqual([r.status_code for r in catalog], [200, 200, 429])

# ----------------------------------------------------------------- lost one-time token
class LostTokenRecoveryTests(WorkflowFixtures):
    """A researcher who never saw the token recovers through the EXISTING path (Admin revokes the credential, the researcher submits a
    new request). There is no re-issue of a completed claim and no second disclosure of a token."""

    def claim_new(self):
        request, body = self.submitted([{"scope": "mpas:read", "target_mode": "all"}])
        self.approve(request, [{"request_item_id": self.item_ids(request)["mpas:read"], "decision": "approved"}])
        redeemed = self.public_post("claims/redeem/", {"claim": self.claim_secret()})
        self.assertEqual(redeemed.status_code, 200, redeemed.content)
        return request, body, redeemed.json()

    def bearer(self, token):
        api = APIClient()
        api.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        return api

    def test_lost_token_is_explained_and_recoverable_by_revoke_then_new_request(self):
        request, body, redeemed = self.claim_new()
        lookup = {"reference": body["reference"], "status_code": body["status_code"]}

        status = self.public_post("requests/status/", lookup).json()
        self.assertEqual((status["claimed"], status["access"]), (True, "active"))
        for phrase in ("did not save it", "cannot be shown again", "revoke it", "submit a new request"):
            self.assertIn(phrase, status["next_step"])

        # the old claim link is dead and cannot be re-issued; the Admin is told the real remedy
        self.assertEqual(self.public_post("claims/redeem/", {"claim": self.claim_secret()}).status_code, 400)
        reissue = self.admin_api.post(f"{ADMIN}{request.pk}/reissue-claim/", {}, format="json")
        self.assertEqual(reissue.status_code, 409)
        self.assertIn("revoke the credential in Research API Access", reissue.json()["detail"])
        self.assertIn("new request", reissue.json()["detail"])
        self.assertEqual(ResearchApiClaim.objects.filter(request=request, claimed_at__isnull=False).count(), 1)

        # existing recovery step 1: the Admin revokes the credential nobody holds
        client = ResearchApiClient.objects.get(token_prefix=redeemed["client"]["token_prefix"])
        revoked = self.admin_api.post(f"{CLIENTS}{client.research_client_id}/revoke/", {"reason": "Researcher lost the token"}, format="json")
        self.assertEqual(revoked.status_code, 200, revoked.content)
        ended = self.public_post("requests/status/", lookup).json()
        self.assertEqual(ended["access"], "ended")
        self.assertIn("Submit a new request", ended["next_step"])
        self.assertIn(self.bearer(redeemed["credential"]).get("/api/v1/research/mpas/").status_code, (401, 403))

        # existing recovery step 2: the same researcher (same email) submits a new request, which is approved and claimed normally
        mail.outbox.clear()
        request2, _ = self.submitted([{"scope": "mpas:read", "target_mode": "all"}])
        self.assertNotEqual(request2.pk, request.pk)
        self.assertEqual(request2.requester_email, request.requester_email)
        self.approve(request2, [{"request_item_id": self.item_ids(request2)["mpas:read"], "decision": "approved"}])
        second = self.public_post("claims/redeem/", {"claim": self.claim_secret()})
        self.assertEqual(second.status_code, 200, second.content)
        token = second.json()["credential"]
        self.assertNotEqual(token, redeemed["credential"])
        self.assertEqual(self.bearer(token).get("/api/v1/research/mpas/").status_code, 200)
        # the replacement never reopens the first request, and each request issued exactly one credential
        self.assertEqual(ResearchApiClient.objects.filter(contact_email=request.requester_email).count(), 2)
        self.assertEqual(self.public_post("requests/status/", lookup).json()["access"], "ended")
