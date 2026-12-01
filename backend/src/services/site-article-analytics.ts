const ENDPOINT = 'https://api.vercel.com/v1/query/web-analytics/visits/aggregate';
const ARTICLE_ROUTE = "route eq '/artigos/[slug]' and environment eq 'production'";
const DAY_MS = 24 * 60 * 60 * 1000;
// The Vercel filter is capped at 2,048 characters, and slugs can be 110 characters.
const MAX_PATHS_PER_QUERY = 10;

type AnalyticsPeriod = 7 | 30;
type ArticlePath = { id: string; slug: string | null };
type MetricRow = {
  timestamp?: string;
  requestPath?: string;
  pageviews: number;
  visitors: number;
};

export function getArticleAnalyticsConfig() {
  const token = process.env.SITE_ARTICLES_VERCEL_TOKEN?.trim();
  const projectId = process.env.SITE_ARTICLES_VERCEL_PROJECT_ID?.trim();
  const teamId = process.env.SITE_ARTICLES_VERCEL_TEAM_ID?.trim();
  return token && projectId ? { token, projectId, teamId } : null;
}

export async function getArticleAnalytics(
  config: NonNullable<ReturnType<typeof getArticleAnalyticsConfig>>,
  days: AnalyticsPeriod,
  articles: ArticlePath[],
) {
  const until = Date.now();
  const dates = Array.from({ length: days }, (_, index) =>
    new Date(until - (days - 1 - index) * DAY_MS).toISOString().slice(0, 10));
  const paths = articles.flatMap(({ id, slug }) =>
    slug ? [{ id, path: '/artigos/' + encodeURIComponent(slug) }] : []);

  async function query(by: 'day' | 'requestPath', filter: string, limit: number): Promise<MetricRow[]> {
    const url = new URL(ENDPOINT);
    url.search = new URLSearchParams({
      projectId: config.projectId,
      since: dates[0],
      until: new Date(until).toISOString(),
      by,
      filter,
      limit: String(limit),
    }).toString();
    if (config.teamId) url.searchParams.set('teamId', config.teamId);
    const response = await fetch(url, {
      headers: { Authorization: 'Bearer ' + config.token },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error('Vercel Web Analytics HTTP ' + response.status);
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== 'object' || !('data' in payload) || !Array.isArray(payload.data)) {
      throw new Error('Unexpected Vercel Web Analytics response');
    }
    const { data } = payload;
    const groupKey = by === 'day' ? 'timestamp' : 'requestPath';
    if (data.some(row => !row || typeof row[groupKey] !== 'string'
      || !Number.isSafeInteger(row.pageviews) || row.pageviews < 0
      || !Number.isSafeInteger(row.visitors) || row.visitors < 0)) {
      throw new Error('Unexpected Vercel Web Analytics response');
    }
    return data;
  }

  const articleRequests: Promise<MetricRow[]>[] = [];
  for (let start = 0; start < paths.length; start += MAX_PATHS_PER_QUERY) {
    const batch = paths.slice(start, start + MAX_PATHS_PER_QUERY);
    const literals = batch.map(({ path }) => "'" + path.replaceAll("'", "''") + "'").join(', ');
    articleRequests.push(query('requestPath', ARTICLE_ROUTE + ' and requestPath in (' + literals + ')', batch.length));
  }
  const [dayRows, ...articleBatches] = await Promise.all([
    query('day', ARTICLE_ROUTE, days),
    ...articleRequests,
  ]);
  const viewsByDate = new Map(dayRows.map(row => [row.timestamp?.slice(0, 10), row.pageviews]));
  const rowsByPath = new Map(articleBatches.flat().map(row => [row.requestPath, row]));
  const daily = dates.map(date => ({ date, views: viewsByDate.get(date) ?? 0 }));
  const byArticle = Object.fromEntries(paths.map(({ id, path }) => {
    const row = rowsByPath.get(path);
    return [id, { views: row?.pageviews ?? 0, visitors: row?.visitors ?? 0 }];
  }));
  return { status: 'ready' as const, totalViews: daily.reduce((total, day) => total + day.views, 0), daily, byArticle };
}
