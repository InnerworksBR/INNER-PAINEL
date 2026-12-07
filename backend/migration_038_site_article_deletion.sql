-- Retira o artigo do painel e do site, preservando suas revisões para auditoria.
BEGIN;

ALTER TABLE site_editorial.articles ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE OR REPLACE FUNCTION site_editorial.article_detail(p_article_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
DECLARE
  result jsonb;
BEGIN
  SELECT site_editorial.article_summary(a) || jsonb_build_object(
    'summary', a.summary, 'cover', a.cover, 'blocks', a.blocks,
    'publishedRevisionId', a.published_revision_id,
    'hasDraftChanges', r.id IS NOT NULL AND
      (a.title, a.summary, a.cover, a.blocks) IS DISTINCT FROM (r.title, r.summary, r.cover, r.blocks),
    'revisions', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object('id', q.id, 'title', q.title, 'publishedAt', q.published_at)
        ORDER BY q.published_at DESC, q.id DESC
      )
      FROM (
        SELECT id, title, published_at FROM site_editorial.revisions
        WHERE article_id = a.id ORDER BY published_at DESC, id DESC LIMIT 20
      ) q
    ), '[]'::jsonb)
  ) INTO result
  FROM site_editorial.articles a
  LEFT JOIN site_editorial.revisions r ON r.id = a.published_revision_id
  WHERE a.id = p_article_id AND a.deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Artigo não encontrado.';
  END IF;
  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.site_article_list(p_actor_id uuid, p_page integer)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
BEGIN
  PERFORM site_editorial.require_manager(p_actor_id);
  IF p_page IS NULL OR p_page NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION USING ERRCODE = 'PT422', MESSAGE = 'Página inválida.';
  END IF;

  RETURN (
    SELECT coalesce(jsonb_agg(
      site_editorial.article_summary(q.article) ORDER BY q.updated_at DESC, q.id DESC
    ), '[]'::jsonb)
    FROM (
      SELECT a AS article, a.id, a.updated_at
      FROM site_editorial.articles a
      WHERE a.deleted_at IS NULL
      ORDER BY a.updated_at DESC, a.id DESC
      OFFSET ((p_page - 1) * 20) LIMIT 21
    ) q
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.site_article_save(
  p_actor_id uuid, p_article_id uuid, p_version integer, p_title text, p_summary text, p_cover jsonb, p_blocks jsonb
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $function$
DECLARE
  current_version integer;
BEGIN
  PERFORM site_editorial.require_manager(p_actor_id);
  SELECT a.version INTO current_version FROM site_editorial.articles a
  WHERE a.id = p_article_id AND a.deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Artigo não encontrado.';
  END IF;
  IF current_version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'O artigo foi atualizado. Recarregue antes de tentar novamente.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM site_editorial.media_ids(p_cover, p_blocks) AS requested(id)
    LEFT JOIN site_editorial.media m ON m.id = requested.id AND m.article_id = p_article_id
    WHERE m.id IS NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT422', MESSAGE = 'Uma das imagens não pertence a este artigo.';
  END IF;

  UPDATE site_editorial.articles SET
    title = p_title, summary = p_summary, cover = p_cover, blocks = p_blocks,
    version = version + 1, updated_at = clock_timestamp()
  WHERE id = p_article_id;
  RETURN site_editorial.article_detail(p_article_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.site_article_add_media(
  p_actor_id uuid, p_article_id uuid, p_media_id uuid, p_width integer, p_height integer
)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $function$
BEGIN
  PERFORM site_editorial.require_manager(p_actor_id);
  PERFORM 1 FROM site_editorial.articles WHERE id = p_article_id AND deleted_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Artigo não encontrado.';
  END IF;

  INSERT INTO site_editorial.media (id, article_id, width, height)
  VALUES (p_media_id, p_article_id, p_width, p_height);
END;
$function$;

CREATE OR REPLACE FUNCTION public.site_article_get_media(p_actor_id uuid, p_article_id uuid, p_media_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = '' AS $function$
BEGIN
  PERFORM site_editorial.require_manager(p_actor_id);
  RETURN EXISTS (
    SELECT 1 FROM site_editorial.media m
    JOIN site_editorial.articles a ON a.id = m.article_id
    WHERE a.id = p_article_id AND a.deleted_at IS NULL AND m.id = p_media_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.site_article_transition(
  p_actor_id uuid, p_actor_email text, p_article_id uuid, p_version integer,
  p_request_id uuid, p_action text, p_revision_id uuid DEFAULT NULL,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $function$
DECLARE
  a site_editorial.articles%ROWTYPE;
  previous_action site_editorial.actions%ROWTYPE;
  revision site_editorial.revisions%ROWTYPE;
  changed_at timestamptz;
BEGIN
  PERFORM site_editorial.require_manager(p_actor_id);
  IF p_action IS NULL OR p_action NOT IN ('publish', 'unpublish', 'restore')
    OR (p_action = 'restore') IS DISTINCT FROM (p_revision_id IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'PT422', MESSAGE = 'Operação de publicação inválida.';
  END IF;

  SELECT * INTO a FROM site_editorial.articles
  WHERE id = p_article_id AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Artigo não encontrado.';
  END IF;

  SELECT * INTO previous_action FROM site_editorial.actions WHERE article_id = p_article_id AND request_id = p_request_id;
  IF FOUND THEN
    IF (previous_action.expected_version, previous_action.action, previous_action.revision_id)
      IS DISTINCT FROM (p_version, p_action, p_revision_id) THEN
      RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'Identificador de operação já utilizado.';
    END IF;
    IF a.version IS DISTINCT FROM previous_action.expected_version + 1 THEN
      RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'O artigo foi atualizado desde a última operação.';
    END IF;
    RETURN site_editorial.article_detail(a.id);
  END IF;
  IF a.version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'O artigo foi atualizado. Recarregue antes de tentar novamente.';
  END IF;

  changed_at := clock_timestamp();

  IF p_action = 'unpublish' THEN
    IF a.published_revision_id IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'O artigo já está fora do ar.';
    END IF;
    DELETE FROM site_public.articles WHERE slug = a.slug;
    a.published_revision_id := NULL;
  ELSE
    IF p_action = 'publish' THEN
      PERFORM site_editorial.check_publishable(a.id, a.title, a.summary, a.cover, a.blocks);
      INSERT INTO site_editorial.revisions (article_id, title, summary, cover, blocks, published_at)
      VALUES (a.id, a.title, a.summary, a.cover, a.blocks, changed_at) RETURNING * INTO revision;
    ELSE
      SELECT * INTO revision FROM site_editorial.revisions WHERE article_id = a.id AND id = p_revision_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Versão do artigo não encontrada.';
      END IF;
      PERFORM site_editorial.check_publishable(a.id, revision.title, revision.summary, revision.cover, revision.blocks);
    END IF;

    a.slug := coalesce(a.slug, site_editorial.assign_slug(a.id, revision.title));
    a.first_published_at := coalesce(a.first_published_at, changed_at);
    a.published_revision_id := revision.id;

    INSERT INTO site_public.articles (slug, title, summary, cover, blocks, published_at, updated_at)
    VALUES (a.slug, revision.title, revision.summary, revision.cover, revision.blocks, a.first_published_at, changed_at)
    ON CONFLICT (slug) DO UPDATE SET
      title = EXCLUDED.title, summary = EXCLUDED.summary, cover = EXCLUDED.cover,
      blocks = EXCLUDED.blocks, updated_at = EXCLUDED.updated_at;

    DELETE FROM site_public.article_media WHERE slug = a.slug;
    INSERT INTO site_public.article_media (media_id, slug)
    SELECT id, a.slug FROM site_editorial.media_ids(revision.cover, revision.blocks) AS media(id);
  END IF;

  UPDATE site_editorial.articles SET
    published_revision_id = a.published_revision_id, first_published_at = a.first_published_at,
    version = version + 1, updated_at = changed_at
  WHERE id = a.id;

  INSERT INTO site_editorial.actions (article_id, request_id, action, expected_version, revision_id)
  VALUES (a.id, p_request_id, p_action, p_version, p_revision_id);

  INSERT INTO public.admin_audit_logs
    (admin_user_id, admin_email, action, entity_type, entity_id, summary, metadata, ip_address, user_agent)
  VALUES (
    p_actor_id, p_actor_email, 'site_article.' || p_action, 'site_article', a.id::text,
    CASE p_action WHEN 'publish' THEN 'Artigo publicado: ' WHEN 'unpublish' THEN 'Artigo retirado: '
      ELSE 'Versão de artigo restaurada: ' END || a.slug,
    jsonb_build_object('requestId', p_request_id, 'publishedRevisionId', a.published_revision_id),
    p_ip, p_user_agent
  );

  RETURN site_editorial.article_detail(a.id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.site_article_delete(
  p_actor_id uuid, p_actor_email text, p_article_id uuid, p_version integer,
  p_ip text DEFAULT NULL, p_user_agent text DEFAULT NULL
)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $function$
DECLARE
  a site_editorial.articles%ROWTYPE;
BEGIN
  PERFORM site_editorial.require_manager(p_actor_id);

  SELECT * INTO a FROM site_editorial.articles WHERE id = p_article_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'Artigo não encontrado.';
  END IF;
  IF a.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;
  IF a.version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION USING ERRCODE = 'PT409', MESSAGE = 'O artigo foi atualizado. Recarregue antes de tentar novamente.';
  END IF;

  -- A exclusão da página pública também retira suas imagens por cascata.
  DELETE FROM site_public.articles WHERE slug = a.slug;

  UPDATE site_editorial.articles SET deleted_at = clock_timestamp(), published_revision_id = NULL
  WHERE id = a.id;

  INSERT INTO public.admin_audit_logs
    (admin_user_id, admin_email, action, entity_type, entity_id, summary, metadata, ip_address, user_agent)
  VALUES (
    p_actor_id, p_actor_email, 'site_article.delete', 'site_article', a.id::text,
    'Artigo excluído: ' || coalesce(nullif(btrim(a.title), ''), 'Artigo sem título'),
    jsonb_build_object('slug', a.slug, 'publishedRevisionId', a.published_revision_id, 'version', a.version),
    p_ip, p_user_agent
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.site_article_delete(uuid, text, uuid, integer, text, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_article_delete(uuid, text, uuid, integer, text, text)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
