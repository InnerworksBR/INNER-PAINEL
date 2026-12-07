BEGIN;

LOCK TABLE public.events IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.event_slugs (
  slug text PRIMARY KEY CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,98}[a-z0-9])?$'),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE
);
CREATE INDEX event_slugs_event_id_idx ON public.event_slugs(event_id);
ALTER TABLE public.event_slugs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_slugs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_slugs TO service_role;

INSERT INTO public.event_slugs (slug, event_id) SELECT slug, id FROM public.events;

CREATE FUNCTION public.events_track_slug()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.slug = OLD.slug THEN
      RETURN NEW;
    END IF;
    IF OLD.status = 'draft' AND NEW.status = 'draft' THEN
      DELETE FROM public.event_slugs WHERE slug = OLD.slug AND event_id = NEW.id;
    END IF;
  END IF;

  INSERT INTO public.event_slugs AS claimed (slug, event_id) VALUES (NEW.slug, NEW.id)
  ON CONFLICT (slug) DO UPDATE SET event_id = EXCLUDED.event_id WHERE claimed.event_id = EXCLUDED.event_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'slug_taken';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER events_track_slug
AFTER INSERT OR UPDATE OF slug ON public.events
FOR EACH ROW EXECUTE FUNCTION public.events_track_slug();

CREATE FUNCTION public.events_read_published(p_slug text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT to_jsonb(e) FROM public.event_slugs s JOIN public.events e ON e.id = s.event_id
  WHERE s.slug = p_slug AND e.status = 'published';
$$;

CREATE TABLE public.event_promo_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES public.events(id) ON DELETE CASCADE,
  code_hash text NOT NULL CHECK (code_hash ~ '^[A-Za-z0-9_-]{43}$'),
  code_hint text CHECK (char_length(code_hint) <= 12),
  label text CHECK (char_length(label) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (event_id, code_hash)
);
ALTER TABLE public.event_promo_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_promo_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.event_promo_codes TO service_role;

INSERT INTO public.event_promo_codes (event_id, code_hash, label, created_at)
SELECT id, promo_code_hash, 'Código anterior', updated_at FROM public.events WHERE promo_code_hash IS NOT NULL;

-- Keep the single-code API working while the panel and API are rolled out.
CREATE FUNCTION public.events_track_legacy_promo()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.promo_code_hash IS NOT DISTINCT FROM OLD.promo_code_hash THEN
      RETURN NEW;
    END IF;
    UPDATE public.event_promo_codes SET revoked_at = NEW.updated_at
    WHERE event_id = NEW.id AND code_hash = OLD.promo_code_hash AND revoked_at IS NULL;
  END IF;

  IF NEW.promo_code_hash IS NOT NULL THEN
    INSERT INTO public.event_promo_codes (event_id, code_hash, label, created_at)
    VALUES (NEW.id, NEW.promo_code_hash, 'Código anterior', NEW.updated_at);
  END IF;
  RETURN NEW;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'promo_code_taken';
END;
$$;
CREATE TRIGGER events_track_legacy_promo
AFTER INSERT OR UPDATE OF promo_code_hash ON public.events
FOR EACH ROW EXECUTE FUNCTION public.events_track_legacy_promo();

CREATE FUNCTION public.events_list_promo_codes(p_event_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(code) ORDER BY code.revoked_at NULLS FIRST, code.created_at DESC, code.id), '[]'::jsonb)
  FROM (
    SELECT id, code_hint, label, created_at, revoked_at FROM public.event_promo_codes WHERE event_id = p_event_id
  ) code;
$$;

CREATE FUNCTION public.events_create_promo_code(
  p_event_id uuid, p_hash text, p_hint text, p_label text, p_now timestamptz
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  code public.event_promo_codes;
BEGIN
  PERFORM FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  INSERT INTO public.event_promo_codes (event_id, code_hash, code_hint, label, created_at)
  VALUES (p_event_id, p_hash, p_hint, p_label, p_now) RETURNING * INTO code;

  RETURN jsonb_build_object('id', code.id, 'code_hint', code.code_hint, 'label', code.label,
    'created_at', code.created_at, 'revoked_at', code.revoked_at);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'promo_code_taken';
END;
$$;

CREATE FUNCTION public.events_revoke_promo_code(p_event_id uuid, p_code_id uuid, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  revoked_hash text;
BEGIN
  PERFORM FROM public.events WHERE id = p_event_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found';
  END IF;

  UPDATE public.event_promo_codes SET revoked_at = coalesce(revoked_at, p_now)
  WHERE id = p_code_id AND event_id = p_event_id
  RETURNING code_hash INTO revoked_hash;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'promo_code_not_found';
  END IF;

  UPDATE public.events SET promo_code_hash = NULL WHERE id = p_event_id AND promo_code_hash = revoked_hash;
END;
$$;

REVOKE ALL ON FUNCTION public.events_track_slug(), public.events_track_legacy_promo(),
  public.events_read_published(text), public.events_list_promo_codes(uuid),
  public.events_create_promo_code(uuid, text, text, text, timestamptz),
  public.events_revoke_promo_code(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.events_read_published(text), public.events_list_promo_codes(uuid),
  public.events_create_promo_code(uuid, text, text, text, timestamptz),
  public.events_revoke_promo_code(uuid, uuid, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.events_save(p_id uuid, p_data jsonb, p_now timestamptz)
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

CREATE OR REPLACE FUNCTION public.events_submit(p_slug text, p_data jsonb, p_ip_key text, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  event public.events;
  registration public.event_registrations;
  normalized_email text := lower(btrim(p_data->>'email'));
BEGIN
  SELECT e.* INTO event FROM public.event_slugs s JOIN public.events e ON e.id = s.event_id
  WHERE s.slug = p_slug AND e.status = 'published' FOR UPDATE OF e;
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

CREATE OR REPLACE FUNCTION public.events_submit_with_promo(p_slug text, p_data jsonb, p_ip_key text, p_now timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  PERFORM public.events_submit(p_slug, p_data - 'promo_code_hash', p_ip_key, p_now);
  -- events_submit holds the event lock, including on a repeat submission with a usable link.
  UPDATE public.event_registrations r SET promo_code_hash = code.code_hash
  FROM public.event_slugs s JOIN public.event_promo_codes code ON code.event_id = s.event_id
  WHERE s.slug = p_slug AND r.event_id = s.event_id AND r.status = 'pending_email'
    AND r.email = lower(btrim(p_data->>'email'))
    AND code.code_hash = (p_data->>'promo_code_hash') AND code.revoked_at IS NULL
    AND r.promo_code_hash IS DISTINCT FROM code.code_hash;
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
    OR (p_actor_id IS NULL AND NOT EXISTS (
      SELECT FROM public.event_promo_codes
      WHERE event_id = p_event_id AND code_hash = registration.promo_code_hash AND revoked_at IS NULL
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

CREATE OR REPLACE FUNCTION public.events_verify_with_promo(
  p_event_id uuid, p_registration_id uuid, p_generation integer, p_now timestamptz
)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  previous_registration public.event_registrations;
BEGIN
  -- Match the lock order of manual decisions and event updates.
  PERFORM FROM public.events WHERE id = p_event_id AND status = 'published' FOR UPDATE;

  SELECT * INTO previous_registration FROM public.event_registrations
  WHERE id = p_registration_id AND event_id = p_event_id;

  PERFORM public.events_verify(p_event_id, p_registration_id, p_generation, p_now);
  IF previous_registration.status = 'pending_email'
    AND EXISTS (
      SELECT FROM public.event_promo_codes
      WHERE event_id = p_event_id AND code_hash = previous_registration.promo_code_hash AND revoked_at IS NULL
    )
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

COMMIT;
