import { ArticleRequestError } from './site-article-content';
import { ARTICLE_IMAGE_MAX_BYTES, normalizeArticleImage } from './site-article-images';

const IMAGE_API = 'https://api.openai.com/v1/images/generations';
const DEFAULT_MODEL = 'gpt-image-2.5-flare';
const FAILURE = 'Não foi possível gerar o banner. Tente novamente em instantes.';

export async function generateArticleBanner(prompt: string, signal: AbortSignal) {
  const apiKey = process.env.SITE_ARTICLES_IMAGE_OPENAI_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new ArticleRequestError('Configure a chave de geração de banners no backend.', 503);

  try {
    const response = await fetch(IMAGE_API, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      body: JSON.stringify({
        model: process.env.SITE_ARTICLES_IMAGE_MODEL?.trim() || DEFAULT_MODEL,
        prompt: 'Crie uma imagem editorial horizontal para a capa de um artigo da InnerWorks. '
          + 'Priorize um ponto focal nítido, margem para recorte e composição legível sem sobrepor texto. '
          + 'Descrição visual: ' + prompt,
        size: '1536x1024',
        quality: 'medium',
        output_format: 'webp',
        output_compression: 85,
        n: 1,
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Image provider rejected the request');
    }
    const payload = await response.json() as { data?: { b64_json?: unknown }[] };
    const encoded = payload.data?.[0]?.b64_json;
    if (typeof encoded !== 'string' || encoded.length > 4 * Math.ceil(ARTICLE_IMAGE_MAX_BYTES / 3)) {
      throw new Error('Image provider returned an invalid image');
    }
    return await normalizeArticleImage(Buffer.from(encoded, 'base64'));
  } catch {
    throw new ArticleRequestError(FAILURE, 502);
  }
}
