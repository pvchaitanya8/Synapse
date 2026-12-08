import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { enrollBrowserDrafts, settledBrowserDraftState, unlockBrowserDrafts } from './browserDraftProtection'
import { chronoMarkersJourney } from './chronoMarkersJourney'
import { chronoTimeZoneJourney } from './chronoTimeZoneJourney'
import { chronoRecurrenceJourney } from './chronoRecurrenceJourney'
import { focusEffortJourney } from './focusEffortJourney'
import { chronoTimeBlockJourney } from './chronoTimeBlockJourney'
import { sectographPreviewJourney } from './sectographPreviewJourney'
import { canvasReferenceJourney } from './canvasReferenceJourney'
import { synixResearchJourney, synixStreamCancellationJourney } from './synixResearchJourney'
import { connectedGraphJourney } from './connectedGraphJourney'
import { graphAuthoringJourney } from './graphAuthoringJourney'
import { graphPathJourney } from './graphPathJourney'
import { graphSavedViewsJourney } from './graphSavedViewsJourney'
import { pageTemplateInsertionJourney } from './pageTemplateInsertionJourney'
import { databankProvenanceJourney } from './databankProvenanceJourney'
import { synixQuestRecoveryJourney, synixQuestReviewJourney } from './synixQuestReviewJourney'
import { synixCalendarJourney } from './synixCalendarJourney'
import { smartMemoJourney } from './smartMemoJourney'
import { pageRestoreConnectedJourney } from './pageRestoreConnectedJourney'
import { notificationAcknowledgmentJourney } from './notificationAcknowledgmentJourney'
import { contextualExportJourney } from './contextualExportJourney'
import { captureDirectProvenanceJourney } from './captureDirectProvenanceJourney'
import { captureArchiveJourney } from './captureArchiveJourney'
import { vaultTagLifecycleJourney } from './vaultTagLifecycleJourney'

test.use({ screenshot: 'off', trace: 'off', video: 'off' })

type Setup = { browser: Browser; context: BrowserContext; page: Page; baseURL?: string }

async function ownedJourney(setup: Setup, info: TestInfo, token: string | undefined, vaultName: string | null,
  run: (page: Page, context: BrowserContext, url: string, draftCode: string) => Promise<void>) {
  const { browser, context, page, baseURL } = setup
  if (!token || !baseURL || !/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL)) {
    throw new Error('Use the owned connected workspace fixture.')
  }
  const isolate = (profile: BrowserContext) => profile.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort())
  await isolate(context)
  await context.addCookies([{ name: 'synapse_web_session', value: token, url: baseURL, httpOnly: true, sameSite: 'Lax' }])
  await page.goto(baseURL)
  await expect(page.getByRole('heading', { name: 'Set up App Lock', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Generate recovery key', exact: true }).click()
  const key = await page.locator('.browser-recovery-key').textContent()
  if (!key) throw new Error('The isolated App Lock fixture has no recovery key.')
  await page.getByLabel('New App Lock passphrase').fill('synthetic databank demonstration')
  await page.getByLabel('Confirm passphrase').fill('synthetic databank demonstration')
  await page.getByLabel('Confirm your saved recovery key').fill(key)
  await page.getByRole('button', { name: 'Enable App Lock' }).click()
  const code = await enrollBrowserDrafts(page)
  await page.getByRole('button', { name: 'Enter workspace', exact: true }).click()
  if (vaultName !== null) {
    await page.getByRole('button', { name: 'New vault', exact: true }).first().click()
    await page.getByLabel('Vault name', { exact: true }).fill(vaultName)
    await page.getByRole('button', { name: 'Create vault', exact: true }).click()
  }
  await expect(page).toHaveURL(/\/workspace\/[0-9a-f-]{36}\/hub$/)
  const url = page.url()

  // Recovery-key setup stays in the unrecorded fixture page.
  const recording = await browser.newContext({ baseURL, colorScheme: 'dark', viewport: { width: 1280, height: 832 },
    storageState: await settledBrowserDraftState(context, baseURL),
    recordVideo: { dir: info.outputPath('recording'), size: { width: 1280, height: 832 } } })
  try {
    await isolate(recording)
    const evidence = await recording.newPage()
    await evidence.goto(url)
    await unlockBrowserDrafts(evidence, code)
    try { await run(evidence, recording, url, code) }
    catch (error) {
      await evidence.screenshot({ path: info.outputPath('first-failure.png'), timeout: 2_000 }).catch(() => undefined)
      throw error
    }
  } finally { await recording.close() }
}

test('restores a named Page version after stale review and lost acknowledgment', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_PAGE_RESTORE_SESSION, 'Page restore history',
    (page, _profile, _url, code) => pageRestoreConnectedJourney(page, info, code))
})

test('keeps a Critical alert unread until its exact acknowledgment is verified', async ({ browser, context, page, baseURL }, info) => {
  test.skip(!process.env.SYNAPSE_E2E_NOTIFICATION_SESSION, 'Requires seeded private notification fixture')
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_NOTIFICATION_SESSION, null,
    (page, _profile, _url, code) => notificationAcknowledgmentJourney(page, info, code))
})

test('exports an open Page and Canvas and rejects an altered reviewed download', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CONTEXT_EXPORT_SESSION, 'Cloud export review',
    (page, _profile, url, code) => contextualExportJourney(page, info, url, code))
})

test('opens current Chrono dates and preserves the remembered Quest view', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CHRONO_MARKER_SESSION, 'Chrono readings',
    (page, _context, url, code) => chronoMarkersJourney(page, info, url, code))
})

test('requires a deliberate repeated calendar offset and persists its instant', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(90_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CHRONO_ZONE_SESSION, 'Timezone review',
    (page, _context, url, code) => chronoTimeZoneJourney(page, info, url, code))
})

test('confirms Focus effort in place and recovers its exact protected request', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_FOCUS_EFFORT_SESSION, 'Focus review',
    (page, context, _url, code) => focusEffortJourney(page, context, info, code))
})

test('reviews a private time block and recovers its original confirmation', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_TIME_BLOCK_SESSION, 'Time-block review',
    (page, _context, url, code) => chronoTimeBlockJourney(page, info, url, code))
})

test('previews an owned Sectograph day and resumes its live clock', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_SECTOGRAPH_SESSION, 'Sectograph keyboard session',
    (page, _context, url, code) => sectographPreviewJourney(page, info, url, code))
})

test('traverses current Canvas and Page references and retires their labels', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CANVAS_REFERENCE_SESSION, 'Canvas readings',
    page => canvasReferenceJourney(page, info))
})

test('grants Synix selected sources and recovers the original simulated answer', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_SYNIX_RESEARCH_SESSION, 'Synix source review',
    (page, _profile, _url, code) => synixResearchJourney(page, info, code, true))
})

test('cancels a partial Synix stream and retains its protected original', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_SYNIX_STREAM_SESSION, 'Synix stream review',
    page => synixStreamCancellationJourney(page, info))
})

test('opens canonical Graph connections and drops a stale authorized projection', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CONNECTED_GRAPH_SESSION, 'Graph readings',
    (page, _profile, _url, code) => connectedGraphJourney(page, info, code))
})

test('reviews and reconciles one simulated Synix Quest without applying its sibling', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_SYNIX_QUEST_SESSION, 'Synix Quest review',
    (page, _context, _url, code) => synixQuestReviewJourney(page, info, code))
})

test('reopens the original Synix Quest proposals after an interrupted answer', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_SYNIX_QUEST_RECOVERY_SESSION, 'Synix Quest recovery',
    (page, _context, _url, code) => synixQuestRecoveryJourney(page, info, code))
})

test('reviews recurring Chrono edits before restoring a series', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CHRONO_RECURRENCE_SESSION, 'Chrono series review',
    (page, _profile, _url, code) => chronoRecurrenceJourney(page, info, code))
})

test('authors the first current Graph link and reopens a Quest from Trash memory', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_GRAPH_AUTHORING_SESSION, 'Graph authoring',
    page => graphAuthoringJourney(page, info))
})

test('traces a current Graph path and masks a retired intermediate', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_GRAPH_PATH_SESSION, 'Graph paths',
    page => graphPathJourney(page, info))
})

test('saves and recovers a private Graph view with current relationships', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_GRAPH_VIEWS_SESSION, 'Saved Graph views',
    page => graphSavedViewsJourney(page, info))
})

test('reviews and recovers a template insertion on the current Page', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_PAGE_TEMPLATE_SESSION, 'Template authoring',
    page => pageTemplateInsertionJourney(page, info))
})

test('follows current Databank filing links in both directions', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_DATABANK_PROVENANCE_SESSION, 'Filing provenance',
    page => databankProvenanceJourney(page, info))
})

test('reopens verified direct Capture filing from a standalone Page and Quest', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CAPTURE_DIRECT_SESSION, 'Direct filing',
    page => captureDirectProvenanceJourney(page, info))
})

test('manages and recovers stable Vault tags across Capture and Search', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(120_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_VAULT_TAG_SESSION, 'Taxonomy workspace',
    (page, _context, _url, code) => vaultTagLifecycleJourney(page, info, code))
})

test('recovers and restores an archived Capture without filing it', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_CAPTURE_ARCHIVE_SESSION, 'Capture archive',
    (page, _context, _url, code) => captureArchiveJourney(page, info, code))
})

test('previews only eligible Synix Calendar events and retires a response on revocation', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(100_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_SYNIX_CALENDAR_SESSION, 'Synix Calendar review',
    (page, _context, _url, code) => synixCalendarJourney(page, info, code))
})


test('reviews and recovers individual Smart Memo outputs while retaining the original', async ({ browser, context, page, baseURL }, info) => {
  test.setTimeout(150_000)
  await ownedJourney({ browser, context, page, baseURL }, info, process.env.SYNAPSE_E2E_SMART_MEMO_SESSION, 'Smart Memo review',
    (page, _context, _url, code) => smartMemoJourney(page, info, code))
})
