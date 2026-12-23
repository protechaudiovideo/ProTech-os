-- A visit is attached to one booked call. Corrections, appointments and
-- recovery decisions are separate from the original call and from outbound mail.
CREATE TABLE core.consultation_updates (
  id uuid PRIMARY KEY,
  booking_id uuid NOT NULL REFERENCES core.lead_call_outcomes(id) ON DELETE CASCADE,
  actor_user_id uuid NOT NULL,
  request_fingerprint text NOT NULL,
  action text NOT NULL CHECK (action IN (
    'site','date','calendar','recording','completed','missed','cancelled','replied','reviewed','continue','stop'
  )),
  property_id uuid REFERENCES core.properties(id) ON DELETE SET NULL,
  visit_on date,
  calendar_booking_id uuid REFERENCES core.calendar_bookings(id) ON DELETE SET NULL,
  consultation_id uuid REFERENCES proposals.consultations(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (property_id IS NULL OR action='site'),
  CHECK ((visit_on IS NOT NULL) = (action IN ('date','calendar'))),
  CHECK (calendar_booking_id IS NULL OR action='calendar'),
  CHECK (consultation_id IS NULL OR action='recording')
);
--> statement-breakpoint
CREATE INDEX consultation_updates_booking_idx ON core.consultation_updates(booking_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX consultation_updates_calendar_idx ON core.consultation_updates(calendar_booking_id) WHERE calendar_booking_id IS NOT NULL;
