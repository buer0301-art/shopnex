import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { db } from '@shopnex/db'
import { createProcedures } from '@shopnex/rpc'
import { hasScope } from '@shopnex/core/scopes'
import { tenantService } from '@shopnex/tenancy'
import {
  aiAppConfigureInput,
  aiAppConfigureOutput,
  aiCapabilitiesOutput,
  aiDiagnosisOutput,
  aiDiagnosisRunInput,
  aiFeedbackOutput,
  aiMediaBannerInput,
  aiMediaDetectTextInput,
  aiMediaDetectTextOutput,
  aiMediaFileOutput,
  aiMediaRetouchInput,
  aiMediaStatusOutput,
  aiMediaTranslateInput,
  aiRunInput,
  aiRunOutput,
  aiSettingsInput,
  aiSettingsOutput,
  aiThemeEditCodeInput,
  aiThemeEditCodeOutput,
  aiThemeEditPageInput,
  aiThemeEditPageOutput,
} from './ai.contract'
import { AI_FEEDBACK } from './ai.schema'
import * as aiService from './generations'
import * as aiDiagnosisService from './diagnosis'
import * as aiMediaService from './media'
import * as aiProviderService from './providers'
import * as aiSettingsService from './builtin'
import * as aiThemeService from './theme-builder'

const { admin, adminOrToken, aiApp, scoped } = createProcedures()

// Tenant-wide AI configuration: restricted strictly to tenant owners and tenant administrators.
const tenantAiManager = admin.use(async ({ context, next }) => {
  if ((context.session as { platformImpersonation?: unknown }).platformImpersonation) {
    throw new ORPCError('FORBIDDEN', { message: 'Exit Platform impersonation first' })
  }
  await tenantService.requireActiveManager(context.user.id, context.shop.tenantId, db)
  return next({ context: { tenantId: context.shop.tenantId } })
})

// AI apps (see @shopnex/marketplace-sdk/ai): register the capabilities they provide for the shop. App tokens only.
export const aiAppApi = {
  configure: aiApp
    .route({ method: 'POST', path: '/admin/ai-app/configure' })
    .output(aiAppConfigureOutput)
    .input(aiAppConfigureInput)
    .handler(async ({ input, context }) => {
      const rows = await aiProviderService.configure(context.shop.id, context.appId, input, db)
      return { capabilities: Object.fromEntries(rows.map((r) => [r.capability, r.url])) }
    }),
}

// Whoever may read the product or collection may ask for a suggestion about it. Saving it is a separate, ordinary
// write (e.g. PATCH /admin/products/{id}). Pages are staff only, like the pages API.
const productReader = scoped('read_products')

export const ai = {
  // What staff can use: capabilities with who provides them (built-in AI first, then installed apps)
  capabilities: adminOrToken
    .route({ method: 'GET', path: '/admin/ai/capabilities' })
    .output(aiCapabilitiesOutput)
    .handler(({ context }) => aiProviderService.available(context.shop.id, db)),

  run: adminOrToken
    .route({ method: 'POST', path: '/admin/ai/run' })
    .output(aiRunOutput)
    .input(aiRunInput)
    .handler(({ input, context }) => {
      const staffOnly =
        input.capability === 'page.content' ||
        input.capability === 'theme.copy' ||
        input.capability === 'theme.palette'
      if (context.token && (staffOnly || !hasScope(context.token.scopes, 'read_products'))) {
        throw new ORPCError('FORBIDDEN', {
          message: staffOnly
            ? 'This AI capability is for staff only'
            : 'This API token needs the read_products scope',
        })
      }
      return aiService.run(
        context.shop.id,
        {
          capability: input.capability,
          subjectId:
            'productId' in input
              ? input.productId
              : 'collectionId' in input
                ? input.collectionId
                : input.capability === 'page.content'
                  ? input.pageId
                  : input.themeId,
          input: input.input,
          providerId: input.providerId,
          userId: context.userId,
        },
        db,
      )
    }),

  // Staff used the suggestion (accepted) or dismissed it (rejected)
  feedback: productReader
    .route({ method: 'POST', path: '/admin/ai/generations/{id}/feedback' })
    .output(aiFeedbackOutput)
    .input(z.object({ id: z.uuid(), feedback: z.enum(AI_FEEDBACK) }))
    .handler(({ input, context }) => aiService.feedback(context.shop.id, input.id, input.feedback, db)),

  // AI Visual & Media Studio (staff session only: writes files to shop storage)
  media: {
    status: admin
      .route({ method: 'GET', path: '/admin/ai/media/status' })
      .output(aiMediaStatusOutput)
      .handler(({ context }) => aiMediaService.status(context.shop.id, db)),
    retouch: admin
      .route({ method: 'POST', path: '/admin/ai/media/retouch' })
      .output(aiMediaFileOutput)
      .input(aiMediaRetouchInput)
      .handler(({ input, context }) => aiMediaService.retouch(context.shop.id, input, context.user.id, db)),
    detectText: admin
      .route({ method: 'POST', path: '/admin/ai/media/detect-text' })
      .output(aiMediaDetectTextOutput)
      .input(aiMediaDetectTextInput)
      .handler(({ input, context }) => aiMediaService.detectText(context.shop.id, input, db)),
    translate: admin
      .route({ method: 'POST', path: '/admin/ai/media/translate' })
      .output(aiMediaFileOutput)
      .input(aiMediaTranslateInput)
      .handler(({ input, context }) => aiMediaService.translateImage(context.shop.id, input, context.user.id, db)),
    banner: admin
      .route({ method: 'POST', path: '/admin/ai/media/banner' })
      .output(aiMediaFileOutput)
      .input(aiMediaBannerInput)
      .handler(({ input, context }) => aiMediaService.generateBanner(context.shop.id, input, context.user.id, db)),
  },

  // AI Theme & Page Builder (staff session only: modifies theme document or code drafts)
  theme: {
    editPage: admin
      .route({ method: 'POST', path: '/admin/ai/theme/edit-page' })
      .output(aiThemeEditPageOutput)
      .input(aiThemeEditPageInput)
      .handler(({ input, context }) => aiThemeService.editPage(context.shop.id, input, context.user.id, db)),
    editCode: admin
      .route({ method: 'POST', path: '/admin/ai/theme/edit-code' })
      .output(aiThemeEditCodeOutput)
      .input(aiThemeEditCodeInput)
      .handler(({ input, context }) => aiThemeService.editCode(context.shop.id, input, context.user.id, db)),
  },

  // AI Store Diagnosis & Growth Doctor
  diagnosis: {
    latest: admin
      .route({ method: 'GET', path: '/admin/ai/diagnosis' })
      .output(aiDiagnosisOutput)
      .handler(({ context }) => aiDiagnosisService.latest(context.shop.id, db)),
    run: admin
      .route({ method: 'POST', path: '/admin/ai/diagnosis/run' })
      .input(aiDiagnosisRunInput)
      .output(aiDiagnosisOutput)
      .handler(({ input, context }) => aiDiagnosisService.run(context.shop.id, context.user.id, db, input?.locale)),
  },
}

// Settings → AI: tenant-level AI shared across all shops in the tenant. Tenant owners/admins only; keys are write-only.
export const aiSettings = {
  get: tenantAiManager
    .route({ method: 'GET', path: '/admin/ai/settings' })
    .output(aiSettingsOutput)
    .handler(({ context }) => aiSettingsService.getSettings(context.tenantId, db)),
  // Checks the request Base URL & API key can use the model first and fails if the provider refuses it
  update: tenantAiManager
    .route({ method: 'PUT', path: '/admin/ai/settings' })
    .output(aiSettingsOutput)
    .input(aiSettingsInput)
    .handler(async ({ input, context }) => {
      const result = await aiSettingsService.save(context.tenantId, input, db)
      await tenantService.recordTenantAudit(db, context.user.id, context.tenantId, 'ai.settings.update', {
        provider: input.provider,
        model: result.settings?.model ?? null,
        baseUrl: result.settings?.baseUrl ?? null,
        imageProvider: result.settings?.imageProvider ?? null,
      })
      return result
    }),
  turnOff: tenantAiManager
    .route({ method: 'POST', path: '/admin/ai/settings/off' })
    .output(aiSettingsOutput)
    .handler(async ({ context }) => {
      const result = await aiSettingsService.turnOff(context.tenantId, db)
      await tenantService.recordTenantAudit(db, context.user.id, context.tenantId, 'ai.settings.off', {})
      return result
    }),
}
