import { databaseErrorDetails } from './database/errors.js'
import { registerImageGenerationRoutes } from './image-generation/routes.js'
import { registerSearchRoutes } from './search/routes.js'
import { registerSpeechRoutes } from './speech/routes.js'
import { registerShelfRoutes } from './shelf/routes.js'
import { registerAccountDeletionRoutes } from './account/routes.js'
import { registerDeviceSessionRoutes } from './auth/device-routes.js'
import { resolveClientIp } from './lib/client-ip.js'
import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import multipart from '@fastify/multipart'
import { ZodError } from 'zod'
import { WORKSPACE_SCREEN_FRAME_HEADER } from '@pulpo/contracts'
import { getConfig, isAllowedOrigin, isAllowedRequestOrigin } from './config.js'
import { AppError } from './lib/errors.js'
import { authenticateApplicationRequest, registerSearchAuthRoutes } from './auth/search-routes.js'
import { registerAuthRoutes } from './auth/routes.js'
import { registerAccountSwitchingRoutes, signedInAccountsCookieName } from './auth/accounts.js'
import { registerBillingHandoffRoutes } from './auth/billing-handoff.js'
import { registerCatalogRoutes } from './catalog/routes.js'
import { registerChatRoutes } from './chats/routes.js'
import { registerApiKeyRoutes } from './api-keys/routes.js'
import { registerPublicApiRoutes } from './public-api/routes.js'
import { registerSettingsRoutes } from './settings/routes.js'
import { registerShareRoutes } from './shares/routes.js'
import { registerMessageReportRoutes } from './message-reports/routes.js'
import { registerUsageRoutes } from './usage/routes.js'
import { registerAdminRoutes } from './admin/routes.js'
import { registerAdminSettingsRoutes } from './admin/settings-routes.js'
import { registerAdminUsageRoutes } from './admin/usage-routes.js'
import { registerAdminRequestAnalyticsRoutes } from './analytics/request-routes.js'
import { registerAdminInsightsRoutes } from './analytics/insights-routes.js'
import { registerAdminSearchAnalyticsRoutes } from './analytics/search-routes.js'
import { registerAdminChatAccess } from './admin/chat-access.js'
import { registerMessageRoutes } from './messages/routes.js'
import { registerAttachmentRoutes } from './attachments/routes.js'
import { registerFileRoutes } from './files/routes.js'
import { registerSidebarRoutes } from './sidebar/routes.js'
import { registerTrashRoutes } from './trash/routes.js'
import { ensureBuiltinCatalog } from './catalog/defaults.js'
import { registerMobileRoutes } from './mobile/routes.js'
import { registerResponseCompression } from './compression.js'
import { registerManagementRoutes } from './management/routes.js'
import { ensureBootstrapPreset } from './bootstrap/ci-preview.js'
import { registerCatalogIconRoutes } from './catalog/icon-routes.js'
import { registerFriendRoutes } from './friends/routes.js'
import { registerPoolRoutes } from './pools/routes.js'
import { registerProfileRoutes } from './profile/routes.js'
import { registerBillingRoutes } from './billing/routes.js'
import { registerAdminBillingRoutes } from './billing/admin-routes.js'
import { registerInviteCodeRoutes } from './invite-codes/routes.js'
import { registerDictationRoutes } from './dictation/routes.js'
import { registerCodexRoutes } from './codex/routes.js'
import { redactComputerTransferToken, registerComputerRoutes } from './computer/routes.js'
import { registerPhoneRoutes } from './phone/routes.js'
import { registerWorkspaceScreenRoutes } from './workspace-screen/routes.js'
import { anthropicErrorBody, isAnthropicApiRequest } from './public-api/anthropic-codec.js'

export async function buildApp() {
  const config = getConfig()
  const app = Fastify({
    logger: {
      level: config.LOG_LEVEL,
      // Fastify's request serializer, except that transfer URLs lose their token (it is a credential).
      serializers: {
        req: (request) => ({
          method: request.method,
          url: redactComputerTransferToken(request.url),
          version: request.headers?.['accept-version'] as string | undefined,
          host: request.host,
          remoteAddress: request.ip,
          remotePort: request.socket?.remotePort,
        }),
      },
    },
    bodyLimit: 2 * 1024 * 1024,
    requestIdHeader: 'x-request-id',
    // Local download routes carry a URL-encoded storage key, including restored object keys.
    routerOptions: { maxParamLength: 4096 },
  })

  app.decorateRequest('requestReceivedAt', null)
  app.addHook('onRequest', async (request) => {
    request.requestReceivedAt = new Date()
  })

  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (request, body, done) => {
    const rawBody = typeof body === 'string' ? body : body.toString('utf8')
    if (request.url.startsWith('/api/billing/webhooks/')) {
      request.rawBody = rawBody
    }
    try {
      done(null, rawBody.length > 0 ? JSON.parse(rawBody) : null)
    } catch {
      done(new AppError(400, 'invalid_json', 'Request body is not valid JSON'))
    }
  })

  await registerResponseCompression(app)
  await app.register(helmet, { contentSecurityPolicy: false })
  await app.register(cookie)
  await app.register(cors, {
    origin: (origin, callback) => callback(null, !origin || isAllowedOrigin(origin, config)),
    // The desktop app's page has its own origin, so every request it makes is cross-origin and is
    // preflighted. The plugin allows only GET, HEAD and POST unless told otherwise, which silently
    // stops every save, rename and delete there.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
    credentials: true,
    // The workspace screen's frames name themselves in a header the viewer sends back.
    exposedHeaders: ['x-speech-duration-seconds', 'retry-after', WORKSPACE_SCREEN_FRAME_HEADER],
  })
  await app.register(rateLimit, {
    max: 300,
    timeWindow: '1 minute',
    keyGenerator: (request) => resolveClientIp(request.raw, config) ?? request.ip,
    errorResponseBuilder: (_request, context) => new AppError(
      context.statusCode, 'rate_limit_exceeded', `Rate limit exceeded, retry in ${context.after}`, 'rate_limit_error',
    ),
  })
  await app.register(multipart, { limits: { fileSize: 20 * 1024 * 1024 * 1024, files: 1 } })

  app.decorateRequest('user', null)
  app.decorateRequest('adminChatAccess', null)
  app.decorateRequest('apiKeyId', null)
  app.decorateRequest('managementTokenId', null)
  app.decorateRequest('managementScopes', null)
  app.decorateRequest('rawBody', null)

  app.addHook('onRequest', async (request) => {
    const path = request.url.split('?', 1)[0]!
    if (
      path === '/health'
      || path === '/ready'
      || path.startsWith('/v1/')
      || path.startsWith('/api/catalog-icons/')
    ) {
      return
    }
    request.user = await authenticateApplicationRequest(request)
  })

  app.addHook('preValidation', async (request) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return
    if (request.url.startsWith('/v1/')) return
    const hasSession = Boolean(request.cookies[config.SESSION_COOKIE_NAME] || request.cookies[signedInAccountsCookieName()])
    if (!hasSession) return
    const origin = request.headers.origin
    if (origin && !isAllowedRequestOrigin(origin, request.headers.host, config)) {
      throw new AppError(403, 'origin_mismatch', 'Request origin is not allowed', 'permission_error')
    }
  })

  app.setErrorHandler((error, request, reply) => {
    if (isAnthropicApiRequest(request.url, request.headers)) {
      // Anthropic SDKs expect their own error envelope on the Messages endpoints.
      if (error instanceof ZodError) {
        const issue = error.issues[0]
        const param = issue?.path.join('.')
        return reply.code(400).send(anthropicErrorBody(400, `${param ? `${param}: ` : ''}${issue?.message ?? 'Invalid request'}`))
      }
      if (error instanceof AppError) return reply.code(error.statusCode).send(anthropicErrorBody(error.statusCode, error.message))
      const status = typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500
      if (status >= 400 && status < 500) {
        return reply.code(status).send(anthropicErrorBody(status, status === 413 ? 'Request body is too large' : error instanceof Error ? error.message : 'Invalid request'))
      }
      request.log.error({ err: error }, 'Unhandled request error')
      return reply.code(500).send(anthropicErrorBody(500, 'Internal server error'))
    }
    if (error instanceof ZodError) {
      const issue = error.issues[0]
      return reply.code(400).send({ error: {
        message: issue?.message ?? 'Invalid request',
        type: 'invalid_request_error',
        code: 'validation_error',
        param: issue?.path.join('.') || null,
      } })
    }
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ error: {
        message: error.message,
        type: error.type,
        code: error.code,
        param: error.param,
      } })
    }
    if (typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 413) {
      const chatImport = request.url.startsWith('/api/chats/import')
      return reply.code(413).send({ error: {
        message: chatImport ? 'Import file is too large' : 'Request body is too large',
        type: 'invalid_request_error',
        code: chatImport ? 'import_too_large' : 'payload_too_large',
        param: null,
      } })
    }
    const databaseError = databaseErrorDetails(error)
    request.log.error(databaseError ? { databaseError } : { err: error }, 'Unhandled request error')
    return reply.code(500).send({ error: {
      message: 'Internal server error',
      type: 'server_error',
      code: 'internal_error',
      param: null,
    } })
  })

  app.get('/health', async () => ({ status: 'ok', service: 'pulpo-api' }))
  await ensureBuiltinCatalog()
  await ensureBootstrapPreset()
  await registerMobileRoutes(app)
  await registerAuthRoutes(app)
  registerSearchAuthRoutes(app)
  await registerAccountSwitchingRoutes(app)
  registerBillingHandoffRoutes(app)
  await registerDeviceSessionRoutes(app)
  await registerAccountDeletionRoutes(app)
  await registerProfileRoutes(app)
  await registerCodexRoutes(app)
  await registerFriendRoutes(app)
  await registerPoolRoutes(app)
  await registerInviteCodeRoutes(app)
  await registerCatalogRoutes(app)
  await registerCatalogIconRoutes(app)
  await registerAdminChatAccess(app)
  await registerShelfRoutes(app)
  await registerChatRoutes(app)
  await registerWorkspaceScreenRoutes(app)
  await registerApiKeyRoutes(app)
  await registerSettingsRoutes(app)
  await registerShareRoutes(app)
  await registerMessageReportRoutes(app)
  await registerUsageRoutes(app)
  await registerAdminRoutes(app)
  await registerAdminSettingsRoutes(app)
  await registerAdminUsageRoutes(app)
  await registerAdminRequestAnalyticsRoutes(app)
  await registerAdminInsightsRoutes(app)
  await registerAdminSearchAnalyticsRoutes(app)
  await registerAdminBillingRoutes(app)
  await registerBillingRoutes(app)
  await registerMessageRoutes(app)
  await registerAttachmentRoutes(app)
  await registerFileRoutes(app)
  await registerSidebarRoutes(app)
  await registerTrashRoutes(app)
  await registerSpeechRoutes(app)
  await registerImageGenerationRoutes(app)
  registerSearchRoutes(app)
  await registerDictationRoutes(app)
  await registerComputerRoutes(app)
  await registerPhoneRoutes(app)
  await registerPublicApiRoutes(app)
  await registerManagementRoutes(app)

  return app
}
