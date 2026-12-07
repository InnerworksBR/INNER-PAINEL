BEGIN;

ALTER TABLE public.events
  ADD COLUMN promo_code_hash text CHECK (promo_code_hash ~ '^[A-Za-z0-9_-]{43}$');

ALTER TABLE public.event_registrations
  ADD COLUMN promo_code_hash text CHECK (promo_code_hash ~ '^[A-Za-z0-9_-]{43}$'),
  ADD COLUMN approved_automatically boolean NOT NULL DEFAULT false,
  DROP CONSTRAINT event_registration_decision_state,
  ADD CONSTRAINT event_registration_decision_state CHECK (
    (status IN ('approved', 'rejected')) = (decided_at IS NOT NULL)
    AND ((status IN ('approved', 'rejected') AND NOT approved_automatically) = (decided_by IS NOT NULL))
    AND (NOT approved_automatically OR status = 'approved')
  );

CREATE FUNCTION public.events_save_with_promo(p_id uuid, p_data jsonb, p_now timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  saved jsonb;
BEGIN
  saved := public.events_save(p_id, p_data - 'promo_code_hash', p_now);
  IF p_data ? 'promo_code_hash' THEN
    UPDATE public.events SET promo_code_hash = p_data->>'promo_code_hash'
    WHERE id = (saved->>'id')::uuid
    RETURNING to_jsonb(events) INTO saved;
  END IF;
  RETURN saved;
END;
$$;

CREATE FUNCTION public.events_submit_with_promo(p_slug text, p_data jsonb, p_ip_key text, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.events_submit(p_slug, p_data - 'promo_code_hash', p_ip_key, p_now);
  -- events_submit holds the event lock, including on a repeat submission with a usable link.
  UPDATE public.event_registrations r SET promo_code_hash = e.promo_code_hash
  FROM public.events e
  WHERE e.slug = p_slug AND r.event_id = e.id AND r.status = 'pending_email'
    AND r.email = lower(btrim(p_data->>'email'))
    AND e.promo_code_hash = (p_data->>'promo_code_hash')
    AND r.promo_code_hash IS DISTINCT FROM e.promo_code_hash;
END;
$$;

CREATE OR REPLACE FUNCTION public.events_decide(
  p_event_id uuid, p_registration_id uuid, p_decision text, p_actor_id uuid, p_now timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
  registration public.event_registrations;
  target_status text;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') OR (p_actor_id IS NULL AND p_decision <> 'approve') THEN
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
  IF registration.status <> 'pending_review' OR p_now >= event.starts_at
    OR (p_actor_id IS NULL AND (
      event.promo_code_hash IS NULL OR event.promo_code_hash IS DISTINCT FROM registration.promo_code_hash
    ))
  THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  IF target_status = 'approved' AND (
    SELECT count(*) FROM public.event_registrations WHERE event_id = p_event_id AND status = 'approved'
  ) >= event.capacity THEN
    RAISE EXCEPTION 'sold_out';
  END IF;

  UPDATE public.event_registrations SET status = target_status, decided_at = p_now, decided_by = p_actor_id,
    approved_automatically = p_actor_id IS NULL,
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

CREATE FUNCTION public.events_verify_with_promo(
  p_event_id uuid, p_registration_id uuid, p_generation integer, p_now timestamptz
)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  active_code_hash text;
  previous_registration public.event_registrations;
BEGIN
  -- Match the lock order of manual decisions and event updates.
  SELECT promo_code_hash INTO active_code_hash FROM public.events
  WHERE id = p_event_id AND status = 'published' FOR UPDATE;

  SELECT * INTO previous_registration FROM public.event_registrations
  WHERE id = p_registration_id AND event_id = p_event_id;

  PERFORM public.events_verify(p_event_id, p_registration_id, p_generation, p_now);
  IF previous_registration.status = 'pending_email'
    AND active_code_hash = previous_registration.promo_code_hash
  THEN
    BEGIN
      PERFORM public.events_decide(p_event_id, p_registration_id, 'approve', NULL, p_now);
      RETURN true;
    EXCEPTION WHEN raise_exception THEN
      -- Keep the verification and leave the registration in the review queue if the last seat was taken.
      IF SQLERRM <> 'sold_out' THEN RAISE; END IF;
    END;
  END IF;

  RETURN COALESCE(previous_registration.approved_automatically, false);
END;
$$;

REVOKE ALL ON FUNCTION public.events_save_with_promo(uuid, jsonb, timestamptz),
  public.events_submit_with_promo(text, jsonb, text, timestamptz),
  public.events_verify_with_promo(uuid, uuid, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.events_save_with_promo(uuid, jsonb, timestamptz),
  public.events_submit_with_promo(text, jsonb, text, timestamptz),
  public.events_verify_with_promo(uuid, uuid, integer, timestamptz) TO service_role;

COMMIT;
