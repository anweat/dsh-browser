import assert from 'node:assert/strict'
import test from 'node:test'
import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client'
import { AutomationAssetsController } from '../src/client/automation-assets-client.ts'
import type { AutomationAsset, AutomationAssetSnapshot } from '../src/automation-assets.ts'

const asset: AutomationAsset = {
  id: 'asset-1', kind: 'userscript', status: 'draft', name: 'Read title', description: '', domains: ['example.com'], tags: [], inputNames: [],
  source: '// ==UserScript==\n// @name Read title\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nreturn document.title',
  revision: 1, testStatus: 'untested', successCount: 0, failureCount: 0,
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}

const snapshot: AutomationAssetSnapshot = {
  policy: {
    enabled: true, persistenceMode: 'suggest', activationMode: 'manual', minSuccessfulRuns: 3, minDistinctSessions: 2,
    successWindowDays: 14, minSuccessRate: 0.8, maxCandidates: 20, candidateTtlDays: 14, maxSuggestionsPerDay: 2,
    maxDrafts: 10, maxActiveAssets: 50, retrievalTopK: 5, catalogTokenBudget: 800,
    modelDevelopmentEnabled: true, maxModelDraftWritesPerSession: 3, maxTestCredentials: 5,
  },
  candidates: [],
  assets: [{
    id: asset.id, kind: asset.kind, status: asset.status, name: asset.name, description: asset.description, domains: asset.domains,
    tags: asset.tags, inputNames: asset.inputNames, revision: asset.revision, testStatus: asset.testStatus,
    successCount: 0, failureCount: 0, updatedAt: asset.updatedAt,
  }],
}

test('client loads summaries first and fetches source only after explicit selection', async () => {
  const endpoints: string[] = []
  const channels: string[] = []
  const payloads: unknown[] = []
  const rpc = {
    async call(channel: string, endpoint: string, payload: unknown) {
      channels.push(channel)
      endpoints.push(endpoint)
      payloads.push(payload)
      return { ok: true, value: ['get', 'test', 'validate'].includes(endpoint) ? asset : snapshot }
    },
  } as unknown as ClientConnectionRpc
  const controller = new AutomationAssetsController(rpc)
  await controller.refresh()
  assert.equal(controller.snapshot().selected, undefined)
  assert.equal(endpoints.includes('get'), false)
  await controller.select(asset.id)
  assert.equal(controller.snapshot().selected?.source?.includes('return document.title'), true)
  assert.equal(endpoints.filter(endpoint => endpoint === 'get').length, 1)
  await controller.inject().testAutomationAsset(asset.id, 'https://example.com/', { query: 'one' })
  const testIndex = endpoints.indexOf('test')
  assert.deepEqual(payloads[testIndex], { id: asset.id, url: 'https://example.com/', inputs: { query: 'one' } })
  // The plugin's own channel, never the shared `/api` one: intercepting that
  // replaces its fallback and 404s every other plugin's endpoint.
  assert.deepEqual(new Set(channels), new Set(['/dsh-browser-assets']))
  controller.dispose()
})

test('a busy call says what it is waiting for (and how many test runs), and the activity clears with busy', async () => {
  const seen: unknown[] = []
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const rpc = {
    async call(_channel: string, endpoint: string) {
      if (endpoint === 'test') await gate
      return { ok: true, value: ['get', 'test', 'validate', 'save'].includes(endpoint) ? asset : snapshot }
    },
  } as unknown as ClientConnectionRpc
  const controller = new AutomationAssetsController(rpc)
  await controller.refresh()
  await controller.select(asset.id)
  const props = controller.inject()
  props.setAssetTestUrl('https://example.com/')
  props.setAssetTestInputs('[{"q":"a"},{"q":"b"}]')
  const running = props.saveAndTestAutomationAsset()
  await new Promise(resolve => setTimeout(resolve, 10))
  const during = controller.snapshot()
  seen.push(during.activity)
  assert.equal(during.busy, true)
  assert.equal(during.activity?.kind, 'test')
  assert.equal(during.activity?.runs, 2)
  assert.equal(typeof during.activity?.startedAt, 'number')
  release()
  await running
  assert.equal(controller.snapshot().busy, false)
  assert.equal(controller.snapshot().activity, undefined)

  // The plain API: one input object is one run; validate has no runs.
  const viaApi = props.testAutomationAsset(asset.id, 'https://example.com/', { q: 'one' })
  assert.deepEqual({ kind: controller.snapshot().activity?.kind, runs: controller.snapshot().activity?.runs }, { kind: 'test', runs: 1 })
  await viaApi
  const validating = props.validateAutomationAsset(asset.id)
  assert.equal(controller.snapshot().activity?.kind, 'validate')
  assert.equal(controller.snapshot().activity?.runs, undefined)
  await validating
  assert.equal(controller.snapshot().activity, undefined)
  controller.dispose()
})
