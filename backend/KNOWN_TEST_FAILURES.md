# Unresolved full-suite backend test failures

Recorded 2026-11-17 during Phase 2B B1, from one run of
`RUN_DATABASE_TESTS=true python manage.py test apps` against the isolated
`test_` database (575 tests). After the B1 cache-test stub fix, 34 remain.

**Status: unresolved. Baseline comparison done 2026-11-18:** the same 34 tests fail at pre-Phase-2B commit `af335c4`
(isolated archive, `manage.py test apps --noinput`, 550 tests, 8 failures + 26 errors), with the same exception type and final message
for every one, so none is attributable to Phase 2B. The underlying cause of each is still undiagnosed (see the comparison in the
B8d baseline report). Original note, kept for history: no clean-baseline run
was made then, because reverting working changes is not permitted. None of these
modules were changed in B1, and none of them exercise approvals, boundary
drafts or the proposal audit hook. Do not fix them as part of Phase 2B.

## apps.identity.tests.AuthenticationIntegrationTests (26)

Common symptom: login responses have no `access` / `user` keys (consistent
with the MFA login flow); one session-count mismatch; one throttle mismatch.

Errors (24):
- test_admin_account_updates_revoke_sessions_and_send_role_notification
- test_admin_and_staff_login_issue_safe_tokens_and_update_last_login
- test_admin_password_reset_forces_change_revokes_sessions_and_notifies_target
- test_admin_password_reset_rejects_self_staff_actor_and_anonymous_actor
- test_admin_password_reset_throttle_only_applies_to_admin_targets
- test_admin_to_admin_reset_fails_closed_without_recovery_key_hash
- test_admin_to_admin_reset_requires_both_credentials_and_fails_closed
- test_admin_user_listing_creation_and_case_insensitive_email_uniqueness
- test_emergency_recovery_authorization_targets_and_confirmation
- test_emergency_recovery_fails_closed_for_missing_or_malformed_key_hash
- test_emergency_recovery_rechecks_actor_status_and_forced_password_state
- test_emergency_recovery_replay_is_rejected_and_throttle_is_scoped
- test_emergency_recovery_suspends_target_revokes_sessions_and_forces_password_change
- test_emergency_recovery_uses_generic_credential_errors_and_audits_without_secrets
- test_existing_access_token_observes_account_disable_and_role_change
- test_last_active_admin_and_self_administration_safeguards
- test_login_issues_ten_minute_access_and_seven_day_refresh_session
- test_me_requires_authentication_and_returns_only_safe_current_identity
- test_profile_is_authenticated_and_only_display_name_is_editable
- test_refresh_lifetime_change_preserves_existing_expiry_and_rotates_sliding_window
- test_refresh_rejects_malformed_and_disabled_user_tokens
- test_refresh_rotates_once_and_logout_revokes_the_refresh_token
- test_self_password_change_hashes_password_revokes_sessions_and_audits_safely
- test_wrong_unknown_and_inactive_accounts_are_denied_generically

Failures (2):
- test_admin_to_admin_reset_allows_active_sessions_and_revokes_all_refresh_sessions (0 != 2 refresh sessions)
- test_login_is_throttled (401 != 429)

## apps.api.test_throttling.ApplicationThrottleTests (5 failures)

Symptom: limits never trigger (200 != 429).
- test_anonymous_limit_uses_remote_addr_and_ignores_untrusted_forwarded_header
- test_authenticated_requests_are_limited_per_user_not_shared
- test_existing_login_and_refresh_scopes_still_throttle
- test_normal_anonymous_request_succeeds_and_limit_returns_retry_after
- test_public_mpa_has_anonymous_and_stricter_gis_limits

## apps.api.tests (3)

- OperationalReadApiIntegrationTests.test_ecosystem_commands_reject_invalid_areas_dates_and_archived_mpas:
  `NameError: name 'child_id' is not defined` inside the test body.
- FieldIncidentWorkflowIntegrationTests.test_staff_admin_lifecycle_privacy_and_audit:
  `KeyError: 0` (expects a bare list; the endpoint is paginated).
- MeatAssessmentWorkflowIntegrationTests.test_staff_owned_lifecycle_and_public_projection:
  expects `[]`, receives a paginated `{"count": 0, ...}` object.

## Update 2026-11-23 (Phases 3E-0A/0B/0C): verified status of the identity and throttling groups

The original records above are kept as written. Verified results on the isolated `test_` database
(`RUN_DATABASE_TESTS=true manage.py test apps.identity.tests.AuthenticationIntegrationTests apps.api.test_throttling --noinput`):
36 tests, all passing.

- **`apps.identity.tests.AuthenticationIntegrationTests` (26 documented): resolved.** Cause was stale test
  infrastructure: the `_login` helper expected tokens from `/auth/login/`, which now issues an MFA challenge, and
  fixtures had no verified-email state. The helper now completes `/auth/login/verify/` with a synthetic OTP injected
  through `apps.identity.services._generate_otp_code`; fixtures record a verified email. A few expectations were updated
  to documented behavior (must-change-password sessions can reach only change-password and logout; the access token of
  a session revoked by an Admin reset is rejected).
- **One genuine production defect was found and fixed (Phase 3E-0C):** a completed MFA login never set
  `users.last_login_at` (only the unused `authenticate_email_password` did). `record_successful_login` now runs in
  `LoginMfaVerifyView` after tokens are issued; a new test covers the non-updating cases.
- **`apps.api.test_throttling.ApplicationThrottleTests` (5 documented): resolved.** The tests patched class-level
  `THROTTLE_RATES`, but `CacheFailureSafeThrottleMixin.get_rate` reads `settings.REST_FRAMEWORK` first. Tests now set
  rates through `override_settings`.
- **Not re-verified:** the three `apps.api.tests` failures listed above, and the rest of the 34 originally recorded
  (these groups were not run in these phases).

## Update 2026-12-15 (MEAT assessment lifecycle): measured baseline at `f8c3b64`

Run on the untouched `f8c3b64` working tree before any lifecycle change, on the isolated `test_` database:
`RUN_DATABASE_TESTS=true python -X utf8 manage.py test apps.api apps.domain apps.research apps.identity.test_migration_verification apps.core --noinput`
(966 tests; FAILED: failures=2, errors=2, skipped=2). The same command after the lifecycle work (985 tests) showed the same four
and no other failure.

- The three `apps.api.tests` failures listed above still fail, with the same messages.
- **Additional pre-existing failure, not recorded before:**
  `apps.api.test_phase2b_staff_admin_flow.StaffToAdminProposalFlowTests.test_every_ui_built_proposal_round_trips_from_staff_to_admin`.
  It fails at `_submit("mpa", "create", self.payloads["mpaCreate"])` with `AssertionError: 400 != 201`, issue code
  `mpa_type_unsupported` ("Choose Locally Managed MPA or NIPAS Protected Seascape. Other classifications are kept only on
  records that already hold them."). The test's `mpaCreate` payload uses a classification that the POL-01 policy (`9d7e51e`) no longer
  accepts for new MPAs. The application behaves as POL-01 intends; the test fixture predates it. Neither the test nor the
  application was changed.
- Not re-run in this baseline: the rest of `apps.identity` (the full module later passed, 343 tests, after the lifecycle work)
  and `apps.api.test_throttling` beyond what `apps.api` includes.
