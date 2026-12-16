// The packed standalone entry of the browser plugin, with every call on its service written to a file. Loaded by the search plugin's
// MCP server through DSH_WEB_BROWSER_MODULE.
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const real = await import(pathToFileURL(process.env.IT_STANDALONE).href)
export function createStandaloneBrowser(options) {
  const browser = real.createStandaloneBrowser(options)
  for (const method of ['searchPage', 'searchResults', 'render', 'snapshot', 'loginPlan', 'siteTurn', 'loginProbe', 'loginHelp', 'authProfileView', 'loginProfiles', 'reportLoginOutcome']) {
    const original = browser.service[method]
    browser.service[method] = function (...args) {
      fs.appendFileSync(process.env.IT_SERVICE_LOG, JSON.stringify({ method, args: JSON.parse(JSON.stringify(args)) }) + '\n')
      return original.apply(this, args)
    }
  }
  return browser
}
