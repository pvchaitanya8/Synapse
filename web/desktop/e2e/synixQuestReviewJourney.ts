import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type TestInfo } from '@playwright/test'
import { unlockBrowserDrafts } from './browserDraftProtection'
import { authorizeSynixResearch } from './synixResearchJourney'

export async function synixQuestReviewJourney(page: Page, info: TestInfo, draftCode: string) {
  const reading = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Synix actions', exact: true }) })
  await expect(reading.getByText('0', { exact: true })).toBeVisible()
  const { permissions, question, ask } = await authorizeSynixResearch(page, info)
  await question.getByRole('combobox', { name: 'Synix request', exact: true }).click()
  await page.getByRole('option', { name: 'Suggest Quests', exact: true }).click()
  await question.getByRole('checkbox', { name: 'Alignment note', exact: true }).check()
  await question.getByRole('textbox', { name: 'Research question', exact: true }).fill('Suggest two private calibration tasks.')
  await ask.click()

  const proposals = question.getByRole('region', { name: 'Quest proposals', exact: true })
  const first = proposals.getByRole('region', { name: 'Inspect reference', exact: true })
  const second = proposals.getByRole('region', { name: 'Check alignment', exact: true })
  await expect(first).toBeVisible()
  await expect(second).toBeVisible()
  const vault = new URL(page.url()).pathname.split('/')[2]
  const checkQuests = async () => {
    const response = await page.request.get(`/api/v1/vaults/${vault}/quests`)
    expect(response.ok()).toBe(true)
    return await response.json() as { title: string }[]
  }
  expect(await checkQuests()).toEqual([])
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 390, height: 844 })
  await second.getByRole('button', { name: 'Review dismissal', exact: true }).click()
  const dismiss = page.getByRole('dialog', { name: 'Dismiss this proposal', exact: true })
  await expect(dismiss.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  expect((await new AxeBuilder({ page }).include('.synix-quest-preview')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations).toEqual([])
  await page.screenshot({ path: info.outputPath('synix-quest-dismissal-390x844.png') })
  await dismiss.getByRole('button', { name: 'Dismiss proposal', exact: true }).click()
  await expect(second.getByRole('status')).toHaveText('Proposal dismissed.')
  expect(await checkQuests()).toEqual([])
  await page.setViewportSize({ width: 1280, height: 832 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' })
  const title = 'Inspect the revised calibration lens'
  const editedTitle = first.getByRole('textbox', { name: 'Quest title', exact: true })
  const reviewButton = first.getByRole('button', { name: 'Review Quest', exact: true })
  const approve = page.getByRole('dialog', { name: 'Approve this Quest', exact: true })
  const peer = await page.context().newPage()
  const recover = '**/synix/connected-turns/*/recover'
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  try {
    await peer.goto('/workspace/' + vault + '/synix')
    await unlockBrowserDrafts(peer, draftCode)
    await peer.getByRole('complementary', { name: 'Workspace navigation', exact: true })
      .getByRole('button', { name: 'Pages', exact: true }).click()
    await peer.getByRole('button', { name: 'New page', exact: true }).click()
    const otherTitle = peer.getByRole('textbox', { name: 'Page title', exact: true })
    await expect(otherTitle).toHaveValue('Untitled')
    await page.bringToFront()
    await editedTitle.fill(title)
    await reviewButton.press('Enter')
    await expect(approve).toBeVisible()
    await page.route(recover, async route => {
      const revalidated = await route.fetch()
      expect(revalidated.status()).toBe(200)
      await held
      await route.fulfill({ response: revalidated }).catch(() => undefined)
    }, { times: 1 })
    await otherTitle.fill('Unrelated bench note')
    const saved = peer.waitForResponse(response => response.url().endsWith('/api/v1/sync/push') && response.ok())
    await otherTitle.blur()
    await saved
    await expect(approve).toHaveCount(0)
    release()
    await expect(editedTitle).toHaveValue(title)
    await expect(second.getByRole('status')).toHaveText('Proposal dismissed.')
  } finally {
    release()
    await page.unroute(recover)
    await peer.close()
  }
  await reviewButton.press('Enter')
  await expect(approve).toContainText(title)
  await expect(approve).toContainText('Alignment note')
  await expect(approve).toContainText('Source revision')
  await expect(approve.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  await page.screenshot({ path: info.outputPath('synix-quest-exact-preview-1280x832.png') })
  const submit = '**/quest-proposals/1/decision', recovery = '**/quest-proposals/1/receipt'
  const approvals: string[] = [], receiptReads: string[] = []
  await page.route(submit, async route => {
    approvals.push(route.request().postData() ?? '')
    const committed = await route.fetch()
    expect(committed.status()).toBe(200)
    await route.abort('failed')
  })
  await page.route(recovery, async route => {
    receiptReads.push(route.request().postData() ?? '')
    await route.continue()
  })
  try {
    await approve.getByRole('button', { name: 'Create Quest', exact: true }).click()
    await expect(first.getByRole('alert')).toContainText('unverified')
    await permissions.getByRole('button', { name: 'Revoke Pages', exact: true }).click()
    const revoke = page.getByRole('dialog', { name: 'Revoke source access', exact: true })
    await revoke.getByRole('button', { name: 'Revoke source access', exact: true }).click()
    await expect(permissions.getByRole('button', { name: 'Allow Pages', exact: true })).toBeVisible()
    await expect(first).toHaveCount(0)
    await page.reload()
    await unlockBrowserDrafts(page, draftCode)
    await page.getByRole('button', { name: /recovery draft/i }).click()
    const protectedDrafts = page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
    await protectedDrafts.getByRole('button', { name: /Original Synix Quest decision/ }).click()
    await protectedDrafts.getByRole('button', { name: 'Check original Quest decision', exact: true }).click()
    await expect(protectedDrafts.getByText('The reviewed Quest was created.', { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('synix-quest-receipt-after-revocation-1280x832.png') })
    await protectedDrafts.getByRole('button', { name: 'Clear verified local copy', exact: true }).click()
    await expect(protectedDrafts.getByText('Changes saved.', { exact: true })).toBeVisible()
    await protectedDrafts.getByRole('button', { name: 'Close recovery', exact: true }).click()
    expect(approvals).toHaveLength(1)
    expect(approvals[0].length).toBeGreaterThan(0)
    expect(receiptReads).toEqual([approvals[0], approvals[0]])
  } finally {
    await page.unroute(submit)
    await page.unroute(recovery)
  }
  expect((await checkQuests()).map(quest => quest.title)).toEqual([title])

  await page.getByRole('complementary', { name: 'Workspace navigation', exact: true })
    .getByRole('button', { name: 'Home', exact: true }).click()
  await expect(reading.getByText('1', { exact: true })).toBeVisible()
  await expect(reading).toContainText('Reviewed Quests and time blocks saved today')
  await page.screenshot({ path: info.outputPath('synix-confirmed-dashboard-reading-1280x832.png') })
}

export async function synixQuestRecoveryJourney(page: Page, info: TestInfo, draftCode: string) {
  const { question, ask } = await authorizeSynixResearch(page, info)
  await question.getByRole('combobox', { name: 'Synix request', exact: true }).click()
  await page.getByRole('option', { name: 'Suggest Quests', exact: true }).click()
  await question.getByRole('checkbox', { name: 'Alignment note', exact: true }).check()
  await question.getByRole('textbox', { name: 'Research question', exact: true }).fill('Suggest two private calibration tasks.')

  const dispatch = '**/synix/connected-turns'
  const submit = '**/quest-proposals/1/decision'
  let sent = 0
  const decisions: string[] = []
  await page.route(dispatch, async route => {
    sent += 1
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort('failed')
  })
  await page.route(submit, async route => {
    decisions.push(route.request().postData() ?? '')
    if (decisions.length === 1) await route.abort('failed')
    else await route.continue()
  })
  const vault = new URL(page.url()).pathname.split('/')[2]
  const quests = async () => {
    const response = await page.request.get(`/api/v1/vaults/${vault}/quests`)
    expect(response.ok()).toBe(true)
    return await response.json() as { title: string }[]
  }
  const openRecovery = async () => {
    await page.reload()
    await unlockBrowserDrafts(page, draftCode)
    await page.getByRole('button', { name: /recovery draft/i }).click()
    return page.getByRole('dialog', { name: 'Recovery drafts', exact: true })
  }
  const openQuestion = async () => {
    const drafts = await openRecovery()
    await drafts.getByRole('button', { name: /Original Synix question/ }).click()
    await drafts.getByRole('button', { name: 'Check original Synix question', exact: true }).click()
    return drafts
  }
  try {
    await ask.click()
    await expect(question.getByRole('alert')).toContainText('The question outcome is unverified.')
    const drafts = await openQuestion()
    const sibling = drafts.getByRole('region', { name: 'Check alignment', exact: true })
    await expect(sibling).toBeVisible()
    expect(await quests()).toEqual([])

    await sibling.getByRole('button', { name: 'Review dismissal', exact: true }).click()
    const dismissal = page.getByRole('dialog', { name: 'Dismiss this proposal', exact: true })
    await dismissal.getByRole('button', { name: 'Dismiss proposal', exact: true }).click()
    await expect(sibling.getByRole('status')).toHaveText('Proposal dismissed.')
    expect(await quests()).toEqual([])

    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    const reopened = await openQuestion()
    const dismissed = reopened.getByRole('region', { name: 'Check alignment', exact: true })
    await expect(dismissed.getByRole('status')).toHaveText('Proposal dismissed.')
    await expect(dismissed.getByRole('button')).toHaveCount(0)
    const first = reopened.getByRole('region', { name: 'Inspect reference', exact: true })
    const title = 'Verify the recovered calibration'
    await first.getByRole('textbox', { name: 'Quest title', exact: true }).fill(title)
    const review = first.getByRole('button', { name: 'Review Quest', exact: true })
    await review.press('Enter')
    const approval = page.getByRole('dialog', { name: 'Approve this Quest', exact: true })
    await expect(approval.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(review).toBeFocused()
    expect(await quests()).toEqual([])
    await review.press('Enter')
    await expect(approval).toContainText(title)
    await page.screenshot({ path: info.outputPath('synix-quest-recovery-review-390x844.png') })
    await approval.getByRole('button', { name: 'Create Quest', exact: true }).click()
    await expect(first.getByRole('alert')).toContainText('unverified')
    expect(await quests()).toEqual([])
    const decision = await openRecovery()
    await decision.getByRole('button', { name: /Original Synix Quest decision/ }).click()
    await decision.getByRole('button', { name: 'Check original Quest decision', exact: true }).click()
    await expect(decision.getByText('No receipt is recorded. The exact reviewed decision remains protected.')).toBeVisible()
    expect(await quests()).toEqual([])
    await decision.getByRole('button', { name: 'Retry exact Quest decision', exact: true }).click()
    await expect(decision.getByText('The reviewed Quest was created.', { exact: true })).toBeVisible()
    await decision.getByRole('button', { name: 'Clear verified local copy', exact: true }).click()
    await expect(decision.getByText('Changes saved.', { exact: true })).toBeVisible()

    const settled = await openQuestion()
    await expect(settled.getByText('Quest created from this proposal.', { exact: true })).toBeVisible()
    await expect(settled.getByText('Proposal dismissed.', { exact: true })).toBeVisible()
    await expect(settled.getByRole('button', { name: 'Review Quest', exact: true })).toHaveCount(0)
    expect((await quests()).map(quest => quest.title)).toEqual([title])
    expect(sent).toBe(1)
    expect(decisions).toHaveLength(2)
    expect(decisions[0]).toBeTruthy()
    expect(decisions[1]).toBe(decisions[0])
    await page.screenshot({ path: info.outputPath('synix-quest-recovery-settled-390x844.png') })
  } finally {
    await page.unroute(dispatch)
    await page.unroute(submit)
  }
}
