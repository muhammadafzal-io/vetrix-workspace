-- AI scribe phase 2 (approved 3 Dec 2026, ADR-T14): only a doctor approves an
-- AI scribe draft, and a doctor is a login linked to a 'dvm' provider
-- (providers.staff_user_id, set on the Team page). One login links to at most
-- one provider per location, so "which doctor approved" has one answer.
-- An index only: the clinic schema stays at 71 tables.

CREATE UNIQUE INDEX providers_location_staff_user_key ON providers (location_id, staff_user_id) WHERE staff_user_id IS NOT NULL;
