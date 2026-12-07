import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type { SupabaseClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import { ArticleRequestError } from './site-article-content';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_INPUT_PIXELS = 25_000_000;
const MAX_DIMENSION = 1600;
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff]);
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SINGLE_FILE_ERROR = 'Envie apenas uma imagem no campo file.';
const INVALID_IMAGE = 'Envie uma imagem JPEG, PNG ou WebP válida de até 25 megapixels.';
export const ARTICLE_IMAGE_BUCKET = 'site-articles';
export const ARTICLE_IMAGE_MAX_BYTES = MAX_FILE_BYTES;

export async function readArticleImage(request: FastifyRequest) {
  let input: Buffer | undefined;
  try {
    for await (const part of request.parts({
      limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 0, parts: 1 },
    })) {
      if (part.type !== 'file') throw new ArticleRequestError(SINGLE_FILE_ERROR);
      const file = await part.toBuffer();
      if (part.fieldname !== 'file') throw new ArticleRequestError(SINGLE_FILE_ERROR);
      input = file;
    }
  } catch (error) {
    if ((error as { code?: string })?.code === 'FST_REQ_FILE_TOO_LARGE') {
      throw new ArticleRequestError('Envie uma imagem de até 8 MB.', 413);
    }
    throw new ArticleRequestError(SINGLE_FILE_ERROR);
  }
  if (!input) throw new ArticleRequestError(SINGLE_FILE_ERROR);
  return normalizeArticleImage(input);
}

export async function normalizeArticleImage(input: Buffer) {
  if (input.length > MAX_FILE_BYTES) throw new ArticleRequestError('Envie uma imagem de até 8 MB.', 413);
  // Select the supported formats before invoking native decoders.
  if (!hasImageHeader(input)) throw new ArticleRequestError(INVALID_IMAGE);
  try {
    const image = sharp(input, { failOn: 'warning', limitInputPixels: MAX_INPUT_PIXELS });
    const { format } = await image.metadata();
    if (format === 'jpeg' || format === 'png' || format === 'webp') {
      return await image
        .autoOrient()
        .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });
    }
  } catch {
    throw new ArticleRequestError(INVALID_IMAGE);
  }
  throw new ArticleRequestError(INVALID_IMAGE);
}

export async function storeArticleImage(
  db: SupabaseClient,
  actorId: string,
  articleId: string,
  { data, info: { width, height } }: Awaited<ReturnType<typeof normalizeArticleImage>>,
  log: FastifyBaseLogger,
) {
  const mediaId = randomUUID();
  const key = mediaId + '.webp';
  const storage = db.storage.from(ARTICLE_IMAGE_BUCKET);
  const uploaded = await storage.upload(key, data, {
    upsert: false,
    contentType: 'image/webp',
    cacheControl: '0',
    headers: { 'cache-control': 'private, no-store' },
  });
  if (uploaded.error) throw uploaded.error;

  const { error } = await db.rpc('site_article_add_media', {
    p_actor_id: actorId,
    p_article_id: articleId,
    p_media_id: mediaId,
    p_width: width,
    p_height: height,
  });
  if (error) {
    // These SQL errors confirm that the registration transaction rolled back.
    if (error.code === '42501' || error.code === 'P0002' || error.code === 'PT422') {
      try {
        const cleanup = await storage.remove([key]);
        if (cleanup.error) throw cleanup.error;
      } catch {
        log.warn({ mediaId }, 'Falha ao remover imagem sem registro editorial');
      }
    }
    throw error;
  }
  return { mediaId, width, height };
}

function hasImageHeader(input: Buffer): boolean {
  return (
    input.subarray(0, JPEG_HEADER.length).equals(JPEG_HEADER) ||
    input.subarray(0, PNG_HEADER.length).equals(PNG_HEADER) ||
    (input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP')
  );
}
