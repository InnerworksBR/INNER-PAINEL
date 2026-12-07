import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';

import adminAuditRoutes from './routes/admin/audit-routes';
import adminEventsRoutes from './routes/admin/events-routes';
import publicEventsRoutes from './routes/public/events-routes';
import siteArticleRoutes from './routes/admin/site-article-routes';
import siteArticlesMcp from './routes/site-articles-mcp';
import siteMarketingRoutes from './routes/admin/site-marketing-routes';
import siteMarketingPublicRoutes from './routes/site-marketing-public-routes';
import adminSecurityRoutes from './routes/admin/security-routes';
import adminDocumentCreatorRoutes from './routes/admin/document-creator-routes';
import clientSecurityRoutes from './routes/client/security-routes';
import adminCompaniesRoutes from './routes/admin/companies-routes';
import adminDashboardRoutes from './routes/admin/dashboard-routes';
import adminDocsRoutes from './routes/admin/docs-routes';
import adminInventoryRoutes from './routes/admin/inventory-routes';
import adminMonitoringRoutes from './routes/admin/monitoring-routes';
import adminMs365Routes from './routes/admin/ms365-routes';
import adminSettingsRoutes from './routes/admin/settings-routes';
import adminUserRoutes from './routes/admin/users-routes';
import adminNocRoutes from './routes/admin/noc-routes';
import agentRoutes from './routes/agent-routes';
import networkAgentRoutes from './routes/network-agent-routes';
import adminNetworkMonitoringRoutes from './routes/admin/network-monitoring-routes';
import authRoutes from './routes/auth';
import clientDashboardRoutes from './routes/client/dashboard-routes';
import clientDocsRoutes from './routes/client/docs-routes';
import clientGlpiRoutes from './routes/client/glpi-routes';
import monthlyGlpiReportRoutes from './routes/client/monthly-glpi-report-routes';
import monthlyGlpiSettingsRoutes from './routes/admin/monthly-glpi-settings-routes';
import clientMetricsRoutes from './routes/client/metrics-routes';
import clientNetworkRoutes from './routes/client/network-routes';
import corsPlugin from './plugins/cors';
import jwtPlugin from './plugins/jwt';
import maintenancePlugin from './plugins/maintenance';
import multipartPlugin from './plugins/multipart';
import supabasePlugin from './plugins/supabase';

export function buildApp(options: FastifyServerOptions = { logger: true }): FastifyInstance {
  const fastify = Fastify(options);

  fastify.register(corsPlugin);
  fastify.register(jwtPlugin);
  fastify.register(supabasePlugin);
  fastify.register(multipartPlugin);
  fastify.register(maintenancePlugin);

  fastify.register(authRoutes, { prefix: '/api/auth' });

  fastify.register(clientGlpiRoutes, { prefix: '/api/client/glpi' });
  fastify.register(monthlyGlpiReportRoutes, { prefix: '/api/client/glpi' });
  fastify.register(clientMetricsRoutes, { prefix: '/api/client/metrics' });
  fastify.register(clientDocsRoutes, { prefix: '/api/client/docs' });
  fastify.register(clientDashboardRoutes, { prefix: '/api/client/dashboard' });
  fastify.register(clientNetworkRoutes, { prefix: '/api/client/network' });
  fastify.register(clientSecurityRoutes, { prefix: '/api/client/security' });
  fastify.register(agentRoutes, { prefix: '/api/agent/v1' });
  fastify.register(networkAgentRoutes, { prefix: '/api/agent/v1' });

  fastify.register(adminUserRoutes, { prefix: '/api/admin/users' });
  fastify.register(siteArticleRoutes, { prefix: '/api/admin/artigos' });
  fastify.register(siteArticlesMcp);
  fastify.register(siteMarketingRoutes, { prefix: '/api/admin/marketing' });
  fastify.register(siteMarketingPublicRoutes, { prefix: '/api/public/ebooks' });
  fastify.register(publicEventsRoutes, { prefix: '/api/public/events' });
  fastify.register(adminEventsRoutes, { prefix: '/api/admin/events' });
  fastify.register(adminCompaniesRoutes, { prefix: '/api/admin/companies' });
  fastify.register(monthlyGlpiSettingsRoutes, { prefix: '/api/admin/companies' });
  fastify.register(adminDocsRoutes, { prefix: '/api/admin/docs' });
  fastify.register(adminDashboardRoutes, { prefix: '/api/admin/dashboard' });
  fastify.register(adminSettingsRoutes, { prefix: '/api/admin/settings' });
  fastify.register(adminAuditRoutes, { prefix: '/api/admin/audit-logs' });
  fastify.register(adminInventoryRoutes, { prefix: '/api/admin/inventory' });
  fastify.register(adminMonitoringRoutes, { prefix: '/api/admin/monitoring' });
  fastify.register(adminNetworkMonitoringRoutes, { prefix: '/api/admin/monitoring' });
  fastify.register(adminMs365Routes, { prefix: '/api/admin/ms365' });
  fastify.register(adminSecurityRoutes, { prefix: '/api/admin/security' });
  fastify.register(adminDocumentCreatorRoutes, { prefix: '/api/admin/documents' });
  fastify.register(adminNocRoutes, { prefix: '/api/admin/noc' });

  fastify.get('/api/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }));

  return fastify;
}
