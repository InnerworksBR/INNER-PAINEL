BEGIN;

CREATE TABLE public.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,98}[a-z0-9])?$'),
  title text NOT NULL CHECK (btrim(title) <> ''),
  description text,
  cover_url text,
  starts_at timestamptz,
  ends_at timestamptz,
  venue_name text,
  venue_address text,
  program jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(program) = 'array'),
  suitable_audience text,
  capacity integer CHECK (capacity > 0),
  registration_deadline timestamptz,
  donation_amount numeric(8, 3),
  donation_unit text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT events_donation_rule CHECK (
    (donation_amount IS NULL AND donation_unit IS NULL)
    OR (donation_amount IS NOT NULL AND donation_amount > 0
      AND donation_unit IS NOT NULL AND donation_unit IN ('kg', 'item')
      AND (donation_unit = 'kg' OR donation_amount = trunc(donation_amount)))
  ),
  CONSTRAINT events_date_order CHECK (
    (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
    AND (registration_deadline IS NULL OR starts_at IS NULL OR registration_deadline <= starts_at)
  ),
  CONSTRAINT events_publication_state CHECK ((status = 'published') = (published_at IS NOT NULL))
);

CREATE INDEX events_published_by_date ON public.events (starts_at, id) WHERE status = 'published';

CREATE TABLE public.event_registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (btrim(full_name) <> ''),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND btrim(email) <> ''),
  phone text NOT NULL CHECK (btrim(phone) <> ''),
  company text NOT NULL CHECK (btrim(company) <> ''),
  job_title text NOT NULL CHECK (btrim(job_title) <> ''),
  marketing_opt_in boolean NOT NULL,
  marketing_preference_at timestamptz NOT NULL,
  marketing_consent_version text NOT NULL CHECK (btrim(marketing_consent_version) <> ''),
  source text,
  medium text,
  campaign text,
  status text NOT NULL DEFAULT 'pending_email'
    CHECK (status IN ('pending_email', 'pending_review', 'approved', 'rejected')),
  verification_generation integer NOT NULL DEFAULT 1 CHECK (verification_generation > 0),
  verification_expires_at timestamptz NOT NULL,
  verified_at timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  approved_at timestamptz,
  ticket_id uuid UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, email),
  UNIQUE (event_id, id),
  CONSTRAINT event_registration_verified_state CHECK ((status <> 'pending_email') = (verified_at IS NOT NULL)),
  CONSTRAINT event_registration_decision_state CHECK (
    (status IN ('approved', 'rejected')) = (decided_by IS NOT NULL)
    AND (status IN ('approved', 'rejected')) = (decided_at IS NOT NULL)
  ),
  CONSTRAINT event_registration_approval_state CHECK (
    (status = 'approved') = (approved_at IS NOT NULL) AND (status = 'approved') = (ticket_id IS NOT NULL)
  )
);

CREATE INDEX event_registrations_in_event ON public.event_registrations (event_id, status, created_at, id);
CREATE INDEX event_registrations_approved ON public.event_registrations (event_id, approved_at) WHERE status = 'approved';

CREATE TABLE public.event_check_ins (
  registration_id uuid PRIMARY KEY,
  event_id uuid NOT NULL,
  checked_in_by uuid NOT NULL,
  checked_in_at timestamptz NOT NULL,
  donation_received boolean NOT NULL,
  donation_amount numeric(8, 3),
  donation_unit text,
  FOREIGN KEY (event_id, registration_id) REFERENCES public.event_registrations(event_id, id) ON DELETE CASCADE,
  CONSTRAINT event_check_ins_donation_snapshot CHECK (
    (donation_received AND donation_amount IS NOT NULL AND donation_unit IS NOT NULL)
    OR (NOT donation_received AND donation_amount IS NULL AND donation_unit IS NULL)
  )
);

CREATE INDEX event_check_ins_by_event ON public.event_check_ins (event_id, checked_in_at);

CREATE TABLE public.event_email_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  registration_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('verification', 'confirmation', 'reminder')),
  generation integer NOT NULL CHECK (generation > 0),
  reminder_for_date date,
  request_id uuid,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'uncertain', 'cancelled')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL,
  lease_token uuid,
  lease_until timestamptz,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (event_id, registration_id) REFERENCES public.event_registrations(event_id, id) ON DELETE CASCADE,
  UNIQUE (registration_id, kind, generation),
  UNIQUE (registration_id, request_id),
  CONSTRAINT event_email_delivery_reminder_date CHECK (
    (kind = 'reminder' AND reminder_for_date IS NOT NULL
      AND generation = reminder_for_date - date '0001-01-01' + 1)
    OR (kind <> 'reminder' AND reminder_for_date IS NULL)
  ),
  CONSTRAINT event_email_delivery_lease_state CHECK (
    (status = 'sending') = (lease_token IS NOT NULL)
    AND (status = 'sending') = (lease_until IS NOT NULL)
  ),
  CONSTRAINT event_email_delivery_sent_state CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);

CREATE INDEX event_email_deliveries_due ON public.event_email_deliveries (next_attempt_at, created_at, id)
  WHERE status = 'pending';
CREATE INDEX event_email_deliveries_lease ON public.event_email_deliveries (lease_until)
  WHERE status = 'sending';
CREATE INDEX event_email_deliveries_verification_history ON public.event_email_deliveries (registration_id, created_at)
  WHERE kind = 'verification';
CREATE INDEX event_email_deliveries_confirmed ON public.event_email_deliveries (registration_id, sent_at)
  WHERE kind = 'confirmation' AND status = 'sent';
CREATE INDEX event_email_deliveries_pending_reminders ON public.event_email_deliveries (event_id, reminder_for_date)
  WHERE kind = 'reminder' AND status = 'pending';

CREATE TABLE public.event_request_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  ip_key text NOT NULL CHECK (length(ip_key) BETWEEN 1 AND 128),
  requested_at timestamptz NOT NULL
);

CREATE INDEX event_request_limits_lookup ON public.event_request_limits (event_id, ip_key, requested_at);
CREATE INDEX event_request_limits_cleanup ON public.event_request_limits (requested_at);

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_check_ins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_email_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_request_limits ENABLE ROW LEVEL SECURITY;

CREATE VIEW public.event_approved_counts WITH (security_invoker = true) AS
SELECT event_id, count(*) AS approved_count
FROM public.event_registrations
WHERE status = 'approved'
GROUP BY event_id;

REVOKE ALL ON public.events, public.event_registrations, public.event_check_ins,
  public.event_email_deliveries, public.event_request_limits, public.event_approved_counts
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.events, public.event_registrations, public.event_check_ins,
  public.event_email_deliveries, public.event_approved_counts TO service_role;
GRANT INSERT, UPDATE, DELETE ON public.events, public.event_registrations, public.event_check_ins,
  public.event_email_deliveries, public.event_request_limits TO service_role;
GRANT SELECT ON public.event_request_limits TO service_role;

CREATE FUNCTION public.events_require_publishable(p_event public.events)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $$
BEGIN
  IF nullif(btrim(p_event.description), '') IS NULL
    OR nullif(btrim(p_event.cover_url), '') IS NULL
    OR p_event.cover_url !~ '^https://[^[:space:]/]+'
    OR p_event.starts_at IS NULL OR p_event.ends_at IS NULL
    OR nullif(btrim(p_event.venue_name), '') IS NULL
    OR nullif(btrim(p_event.venue_address), '') IS NULL
    OR jsonb_array_length(p_event.program) = 0
    OR nullif(btrim(p_event.suitable_audience), '') IS NULL
    OR p_event.capacity IS NULL OR p_event.registration_deadline IS NULL
  THEN
    RAISE EXCEPTION 'event_invalid';
  END IF;
END;
$$;

CREATE FUNCTION public.events_save(p_id uuid, p_data jsonb, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  incoming public.events;
  previous public.events;
  saved public.events;
  approved_count bigint;
BEGIN
  IF jsonb_typeof(p_data) IS DISTINCT FROM 'object'
    OR (p_data->>'donation_amount' IS NOT NULL AND scale((p_data->>'donation_amount')::numeric) > 3)
  THEN
    RAISE EXCEPTION 'event_invalid';
  END IF;

  incoming := jsonb_populate_record(NULL::public.events, p_data);
  incoming.program := coalesce(incoming.program, '[]'::jsonb);
  IF jsonb_typeof(incoming.program) <> 'array' THEN
    RAISE EXCEPTION 'event_invalid';
  END IF;
  IF EXISTS (
    SELECT FROM jsonb_array_elements(incoming.program) AS item(value)
    WHERE jsonb_typeof(item.value) <> 'object'
      OR jsonb_typeof(item.value->'time') IS DISTINCT FROM 'string'
      OR item.value->>'time' !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      OR jsonb_typeof(item.value->'title') IS DISTINCT FROM 'string'
      OR btrim(item.value->>'title') = ''
  ) THEN
    RAISE EXCEPTION 'event_invalid';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.events (
      slug, title, description, cover_url, starts_at, ends_at, venue_name, venue_address, program, suitable_audience,
      capacity, registration_deadline, donation_amount, donation_unit, created_at, updated_at
    ) VALUES (
      incoming.slug, incoming.title, incoming.description, incoming.cover_url, incoming.starts_at, incoming.ends_at,
      incoming.venue_name, incoming.venue_address, incoming.program, incoming.suitable_audience, incoming.capacity,
      incoming.registration_deadline, incoming.donation_amount, incoming.donation_unit, p_now, p_now
    ) RETURNING * INTO saved;
    RETURN to_jsonb(saved);
  END IF;

  SELECT * INTO previous FROM public.events WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  IF previous.status = 'published' THEN
    PERFORM public.events_require_publishable(incoming);
    IF incoming.slug IS DISTINCT FROM previous.slug THEN
      RAISE EXCEPTION 'slug_locked';
    END IF;
  END IF;

  SELECT count(*) INTO approved_count FROM public.event_registrations
  WHERE event_id = p_id AND status = 'approved';
  IF approved_count > 0 THEN
    IF incoming.capacity IS NULL OR incoming.capacity < approved_count THEN
      RAISE EXCEPTION 'capacity_below_approved';
    END IF;
    IF (incoming.donation_amount, incoming.donation_unit)
      IS DISTINCT FROM (previous.donation_amount, previous.donation_unit)
    THEN
      RAISE EXCEPTION 'donation_locked';
    END IF;
  END IF;

  UPDATE public.events SET
    slug = incoming.slug, title = incoming.title, description = incoming.description, cover_url = incoming.cover_url,
    starts_at = incoming.starts_at, ends_at = incoming.ends_at, venue_name = incoming.venue_name,
    venue_address = incoming.venue_address, program = incoming.program, suitable_audience = incoming.suitable_audience,
    capacity = incoming.capacity, registration_deadline = incoming.registration_deadline,
    donation_amount = incoming.donation_amount, donation_unit = incoming.donation_unit, updated_at = p_now
  WHERE id = p_id
  RETURNING * INTO saved;

  IF previous.status = 'published'
    AND (previous.starts_at AT TIME ZONE 'America/Sao_Paulo')::date
      IS DISTINCT FROM (saved.starts_at AT TIME ZONE 'America/Sao_Paulo')::date
  THEN
    UPDATE public.event_email_deliveries SET status = 'cancelled', last_error = 'reminder_rescheduled', updated_at = p_now
    WHERE event_id = p_id AND kind = 'reminder' AND status = 'pending'
      AND reminder_for_date <> (saved.starts_at AT TIME ZONE 'America/Sao_Paulo')::date;
  END IF;
  RETURN to_jsonb(saved);
EXCEPTION
  WHEN unique_violation THEN RAISE EXCEPTION 'slug_taken';
  WHEN check_violation OR not_null_violation OR invalid_text_representation OR numeric_value_out_of_range
    OR invalid_datetime_format OR datetime_field_overflow THEN RAISE EXCEPTION 'event_invalid';
END;
$$;

CREATE FUNCTION public.events_publish(p_event_id uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
BEGIN
  SELECT * INTO event FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  IF event.status = 'published' THEN
    RETURN to_jsonb(event);
  END IF;
  PERFORM public.events_require_publishable(event);
  IF event.registration_deadline <= p_now THEN
    RAISE EXCEPTION 'event_invalid';
  END IF;

  UPDATE public.events SET status = 'published', published_at = p_now, updated_at = p_now
  WHERE id = p_event_id
  RETURNING * INTO event;
  RETURN to_jsonb(event);
END;
$$;

CREATE FUNCTION public.events_submit(p_slug text, p_data jsonb, p_ip_key text, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
  registration public.event_registrations;
  normalized_email text := lower(btrim(p_data->>'email'));
BEGIN
  SELECT * INTO event FROM public.events WHERE slug = p_slug AND status = 'published' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;
  IF p_now >= event.registration_deadline OR p_now >= event.starts_at THEN
    RAISE EXCEPTION 'registration_closed';
  END IF;
  IF (SELECT count(*) FROM public.event_registrations WHERE event_id = event.id AND status = 'approved') >= event.capacity THEN
    RAISE EXCEPTION 'sold_out';
  END IF;
  IF (SELECT count(*) FROM public.event_request_limits
      WHERE event_id = event.id AND ip_key = p_ip_key AND requested_at > p_now - interval '10 minutes') >= 20
  THEN
    RAISE EXCEPTION 'rate_limited';
  END IF;
  INSERT INTO public.event_request_limits (event_id, ip_key, requested_at) VALUES (event.id, p_ip_key, p_now);

  SELECT * INTO registration FROM public.event_registrations
  WHERE event_id = event.id AND email = normalized_email FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.event_registrations (
      event_id, full_name, email, phone, company, job_title, marketing_opt_in, marketing_preference_at,
      marketing_consent_version, source, medium, campaign, verification_expires_at, created_at, updated_at
    ) VALUES (
      event.id, btrim(p_data->>'full_name'), normalized_email, btrim(p_data->>'phone'), btrim(p_data->>'company'),
      btrim(p_data->>'job_title'), (p_data->>'marketing_opt_in')::boolean, p_now, p_data->>'marketing_consent_version',
      p_data->>'source', p_data->>'medium', p_data->>'campaign', least(p_now + interval '24 hours', event.starts_at),
      p_now, p_now
    ) RETURNING * INTO registration;
  ELSE
    IF registration.status <> 'pending_email'
      OR EXISTS (
        SELECT FROM public.event_email_deliveries d
        WHERE d.registration_id = registration.id AND d.kind = 'verification'
          AND d.created_at > p_now - interval '10 minutes'
      )
      OR (SELECT count(*) FROM public.event_email_deliveries d
          WHERE d.registration_id = registration.id AND d.kind = 'verification'
            AND d.created_at > p_now - interval '24 hours') >= 3
    THEN
      RETURN;
    END IF;

    UPDATE public.event_registrations SET verification_generation = verification_generation + 1,
      verification_expires_at = least(p_now + interval '24 hours', event.starts_at), updated_at = p_now
    WHERE id = registration.id RETURNING * INTO registration;
    UPDATE public.event_email_deliveries SET status = 'cancelled', updated_at = p_now
    WHERE registration_id = registration.id AND kind = 'verification' AND status = 'pending';
  END IF;

  INSERT INTO public.event_email_deliveries (event_id, registration_id, kind, generation, next_attempt_at, created_at, updated_at)
  VALUES (event.id, registration.id, 'verification', registration.verification_generation, p_now, p_now, p_now);
END;
$$;

CREATE FUNCTION public.events_verify(p_event_id uuid, p_registration_id uuid, p_generation integer, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
  registration public.event_registrations;
BEGIN
  SELECT * INTO event FROM public.events WHERE id = p_event_id AND status = 'published' FOR SHARE;
  IF NOT FOUND OR p_now >= event.starts_at THEN
    RAISE EXCEPTION 'verification_invalid';
  END IF;

  SELECT * INTO registration FROM public.event_registrations
  WHERE id = p_registration_id AND event_id = p_event_id FOR UPDATE;
  IF NOT FOUND OR registration.verification_generation IS DISTINCT FROM p_generation
    OR p_now >= registration.verification_expires_at
  THEN
    RAISE EXCEPTION 'verification_invalid';
  END IF;

  IF registration.status = 'pending_email' THEN
    UPDATE public.event_registrations SET status = 'pending_review', verified_at = p_now, updated_at = p_now
    WHERE id = p_registration_id;
  END IF;
END;
$$;

CREATE FUNCTION public.events_decide(
  p_event_id uuid, p_registration_id uuid, p_decision text, p_actor_id uuid, p_now timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
  registration public.event_registrations;
  target_status text;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') OR p_actor_id IS NULL THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  target_status := CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END;

  SELECT * INTO event FROM public.events WHERE id = p_event_id AND status = 'published' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  SELECT * INTO registration FROM public.event_registrations
  WHERE id = p_registration_id AND event_id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration_not_found';
  END IF;
  IF registration.status = target_status THEN
    RETURN to_jsonb(registration);
  END IF;
  IF registration.status <> 'pending_review' OR p_now >= event.starts_at THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  IF target_status = 'approved' AND (
    SELECT count(*) FROM public.event_registrations WHERE event_id = p_event_id AND status = 'approved'
  ) >= event.capacity THEN
    RAISE EXCEPTION 'sold_out';
  END IF;

  UPDATE public.event_registrations SET status = target_status, decided_at = p_now, decided_by = p_actor_id,
    approved_at = CASE WHEN target_status = 'approved' THEN p_now END,
    ticket_id = CASE WHEN target_status = 'approved' THEN gen_random_uuid() END,
    updated_at = p_now
  WHERE id = p_registration_id
  RETURNING * INTO registration;

  IF target_status = 'approved' THEN
    INSERT INTO public.event_email_deliveries (event_id, registration_id, kind, generation, next_attempt_at, created_at, updated_at)
    VALUES (p_event_id, p_registration_id, 'confirmation', 1, p_now, p_now, p_now);
  END IF;
  RETURN to_jsonb(registration);
END;
$$;

CREATE FUNCTION public.events_check_in(
  p_event_id uuid, p_registration_id uuid, p_donation_received boolean, p_actor_id uuid, p_now timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
  entry public.event_check_ins;
BEGIN
  SELECT * INTO event FROM public.events WHERE id = p_event_id AND status = 'published' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  PERFORM FROM public.event_registrations
  WHERE id = p_registration_id AND event_id = p_event_id AND status = 'approved' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration_not_found';
  END IF;

  SELECT * INTO entry FROM public.event_check_ins WHERE registration_id = p_registration_id;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'already_checked_in', 'checked_in_at', entry.checked_in_at,
      'donation_received', entry.donation_received);
  END IF;

  IF p_now < (((event.starts_at AT TIME ZONE 'America/Sao_Paulo')::date)::timestamp AT TIME ZONE 'America/Sao_Paulo')
    OR p_now >= event.ends_at
  THEN
    RAISE EXCEPTION 'check_in_closed';
  END IF;
  IF event.donation_amount IS NOT NULL AND p_donation_received IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'donation_required';
  END IF;

  INSERT INTO public.event_check_ins (registration_id, event_id, checked_in_by, checked_in_at,
    donation_received, donation_amount, donation_unit)
  VALUES (p_registration_id, p_event_id, p_actor_id, p_now, event.donation_amount IS NOT NULL,
    event.donation_amount, event.donation_unit)
  RETURNING * INTO entry;
  RETURN jsonb_build_object('outcome', 'recorded', 'checked_in_at', entry.checked_in_at,
    'donation_received', entry.donation_received);
END;
$$;

CREATE FUNCTION public.events_reminder_at(p_starts_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (((p_starts_at AT TIME ZONE 'America/Sao_Paulo')::date - 1) + time '10:00') AT TIME ZONE 'America/Sao_Paulo';
$$;

CREATE FUNCTION public.events_enqueue_reminders(p_now timestamptz)
RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event_day date := (p_now AT TIME ZONE 'America/Sao_Paulo')::date + 1;
  cutoff timestamptz := ((event_day - 1) + time '10:00') AT TIME ZONE 'America/Sao_Paulo';
  enqueued integer;
BEGIN
  DELETE FROM public.event_request_limits WHERE requested_at <= p_now - interval '10 minutes';
  IF p_now < cutoff THEN RETURN 0; END IF;

  WITH events_on_day AS MATERIALIZED (
    SELECT id FROM public.events
    WHERE status = 'published'
      AND starts_at >= (event_day::timestamp AT TIME ZONE 'America/Sao_Paulo')
      AND starts_at < ((event_day + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')
    FOR SHARE
  )
  INSERT INTO public.event_email_deliveries AS existing (
    event_id, registration_id, kind, generation, reminder_for_date, next_attempt_at, created_at, updated_at
  )
  SELECT r.event_id, r.id, 'reminder', event_day - date '0001-01-01' + 1, event_day, p_now, p_now, p_now
  FROM events_on_day e
  JOIN public.event_registrations r ON r.event_id = e.id
  WHERE r.status = 'approved'
    AND r.approved_at < cutoff
    AND EXISTS (
      SELECT FROM public.event_email_deliveries d
      WHERE d.registration_id = r.id AND d.kind = 'confirmation' AND d.status = 'sent'
        AND d.sent_at <= cutoff
    )
  ON CONFLICT (registration_id, kind, generation) DO UPDATE SET
    status = 'pending', last_error = NULL, next_attempt_at = p_now, updated_at = p_now
  WHERE existing.status = 'cancelled' AND existing.last_error = 'reminder_rescheduled';
  GET DIAGNOSTICS enqueued = ROW_COUNT;
  RETURN enqueued;
END;
$$;

CREATE FUNCTION public.events_claim_delivery(p_token uuid, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  job public.event_email_deliveries;
BEGIN
  -- A worker may have reached SMTP before its lease expired. Preserve that outcome for manual review.
  UPDATE public.event_email_deliveries SET status = 'uncertain', lease_token = NULL, lease_until = NULL,
    last_error = 'worker_lease_expired', updated_at = p_now
  WHERE status = 'sending' AND lease_until <= p_now;

  -- Obsolete links and messages outside the delivery window are removed from the pending queue.
  UPDATE public.event_email_deliveries d SET status = 'cancelled', updated_at = p_now,
    last_error = CASE
      WHEN d.kind = 'reminder' AND d.reminder_for_date <> (e.starts_at AT TIME ZONE 'America/Sao_Paulo')::date
        THEN 'reminder_rescheduled'
      WHEN d.kind = 'reminder' THEN 'reminder_window_closed'
      ELSE d.last_error
    END
  FROM public.events e, public.event_registrations r
  WHERE d.event_id = e.id AND d.registration_id = r.id AND d.status = 'pending' AND d.next_attempt_at <= p_now
    AND (
      (d.kind = 'verification' AND (r.status <> 'pending_email' OR d.generation <> r.verification_generation
        OR p_now >= least(r.verification_expires_at, e.starts_at)))
      OR (d.kind = 'reminder' AND (d.reminder_for_date <> (e.starts_at AT TIME ZONE 'America/Sao_Paulo')::date
        OR d.reminder_for_date <= (p_now AT TIME ZONE 'America/Sao_Paulo')::date))
      OR (d.kind = 'confirmation' AND p_now >= e.ends_at)
    );

  WITH due AS (
    SELECT d.id
    FROM public.event_email_deliveries d
    JOIN public.events e ON e.id = d.event_id
    WHERE d.status = 'pending' AND d.next_attempt_at <= p_now
      AND (d.kind <> 'reminder' OR (d.reminder_for_date = (e.starts_at AT TIME ZONE 'America/Sao_Paulo')::date
        AND d.reminder_for_date > (p_now AT TIME ZONE 'America/Sao_Paulo')::date
        AND p_now >= public.events_reminder_at(e.starts_at)))
    ORDER BY d.next_attempt_at, d.created_at, d.id
    LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  )
  UPDATE public.event_email_deliveries d SET status = 'sending', lease_token = p_token,
    lease_until = p_now + interval '5 minutes', attempts = d.attempts + 1, updated_at = p_now
  FROM due WHERE d.id = due.id
  RETURNING d.* INTO job;

  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN to_jsonb(job);
END;
$$;

CREATE FUNCTION public.events_finish_delivery(
  p_id uuid, p_token uuid, p_status text, p_error text, p_next_attempt_at timestamptz, p_now timestamptz
)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('sent', 'pending', 'failed', 'uncertain', 'cancelled')
    OR (p_status = 'pending' AND (p_next_attempt_at IS NULL OR p_next_attempt_at <= p_now))
  THEN
    RAISE EXCEPTION 'delivery_status_invalid';
  END IF;

  UPDATE public.event_email_deliveries SET status = p_status, last_error = left(p_error, 200),
    lease_token = NULL, lease_until = NULL, next_attempt_at = coalesce(p_next_attempt_at, next_attempt_at),
    sent_at = CASE WHEN p_status = 'sent' THEN p_now END, updated_at = p_now
  WHERE id = p_id AND status = 'sending' AND lease_token = p_token AND lease_until > p_now;
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.events_resend_ticket(p_event_id uuid, p_registration_id uuid, p_request_id uuid, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
  previous_job public.event_email_deliveries;
BEGIN
  SELECT * INTO event FROM public.events WHERE id = p_event_id AND status = 'published' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  PERFORM FROM public.event_registrations
  WHERE id = p_registration_id AND event_id = p_event_id AND status = 'approved' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'registration_not_found';
  END IF;
  IF EXISTS (
    SELECT FROM public.event_email_deliveries
    WHERE registration_id = p_registration_id AND request_id = p_request_id
  ) THEN RETURN;
  END IF;

  SELECT * INTO previous_job FROM public.event_email_deliveries
  WHERE registration_id = p_registration_id AND kind = 'confirmation'
  ORDER BY generation DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND OR previous_job.status NOT IN ('failed', 'uncertain') OR p_request_id IS NULL OR p_now >= event.ends_at THEN
    RAISE EXCEPTION 'resend_unavailable';
  END IF;

  INSERT INTO public.event_email_deliveries (
    event_id, registration_id, kind, generation, request_id, next_attempt_at, created_at, updated_at
  ) VALUES (p_event_id, p_registration_id, 'confirmation', previous_job.generation + 1, p_request_id, p_now, p_now, p_now);
END;
$$;

REVOKE ALL ON FUNCTION
  public.events_require_publishable(public.events),
  public.events_save(uuid, jsonb, timestamptz),
  public.events_publish(uuid, timestamptz),
  public.events_submit(text, jsonb, text, timestamptz),
  public.events_verify(uuid, uuid, integer, timestamptz),
  public.events_decide(uuid, uuid, text, uuid, timestamptz),
  public.events_check_in(uuid, uuid, boolean, uuid, timestamptz),
  public.events_reminder_at(timestamptz),
  public.events_enqueue_reminders(timestamptz),
  public.events_claim_delivery(uuid, timestamptz),
  public.events_finish_delivery(uuid, uuid, text, text, timestamptz, timestamptz),
  public.events_resend_ticket(uuid, uuid, uuid, timestamptz)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.events_require_publishable(public.events),
  public.events_save(uuid, jsonb, timestamptz),
  public.events_publish(uuid, timestamptz),
  public.events_submit(text, jsonb, text, timestamptz),
  public.events_verify(uuid, uuid, integer, timestamptz),
  public.events_decide(uuid, uuid, text, uuid, timestamptz),
  public.events_check_in(uuid, uuid, boolean, uuid, timestamptz),
  public.events_reminder_at(timestamptz),
  public.events_enqueue_reminders(timestamptz),
  public.events_claim_delivery(uuid, timestamptz),
  public.events_finish_delivery(uuid, uuid, text, text, timestamptz, timestamptz),
  public.events_resend_ticket(uuid, uuid, uuid, timestamptz)
TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
