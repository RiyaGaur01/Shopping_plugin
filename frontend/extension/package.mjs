import { writeFileSync } from 'node:fs'
const manifest = {
  manifest_version: 3, name: 'Saarthi Shopping Copilot', version: '0.3.0', minimum_chrome_version: '116',
  description: 'Consent-based shopping conversation and guarded browser navigation.',
  permissions: ['sidePanel', 'activeTab', 'tabs', 'scripting', 'storage', 'webNavigation'],
  host_permissions: ['http://127.0.0.1:8000/*', ...['mail.google.com', 'www.amazon.in', 'amazon.in', 'www.flipkart.com', 'flipkart.com', 'www.myntra.com', 'www.ajio.com', 'www.nykaafashion.com', 'www.tatacliq.com', 'in.puma.com', 'www.nike.com', 'www.adidas.co.in', 'www.croma.com', 'www.reliancedigital.in', 'www.nykaa.com', 'www.ikea.com', 'www.bigbasket.com', 'www.crossword.in', 'www.pepperfry.com', 'www.urbanladder.com', 'hamleys.in', 'www.decathlon.in'].map((host) => `https://${host}/*`)],
  background: { service_worker: 'worker.js', type: 'module' },
  side_panel: { default_path: 'extension/sidepanel.html' }, action: { default_title: 'Open Saarthi' },
  content_security_policy: { extension_pages: "script-src 'self'; object-src 'none'; base-uri 'none'" },
}
writeFileSync('dist-extension/manifest.json', JSON.stringify(manifest, null, 2))

// SAARTHI_ORB_PACKAGE_V1: preserves orb across future extension builds.
import { readFileSync as saarthiRead, writeFileSync as saarthiWrite, copyFileSync as saarthiCopy } from 'node:fs'
{
  const path = 'dist-extension/manifest.json'
  const manifest = JSON.parse(saarthiRead(path, 'utf8'))
  // Gmail receives no always-on orb/content script. Its DOM is inspected only
  // through a bounded, user-commanded isolated-world call in the worker.
  const matches = (manifest.host_permissions || []).filter(p => p.startsWith('https://') && !p.includes('mail.google.com'))
  manifest.content_scripts = (manifest.content_scripts || []).filter(entry => !(entry.js || []).includes('orbContent.js'))
  manifest.content_scripts.push({ matches, js: ['shoppingDialogueCore.js', 'audioVad.js', 'orbContent.js'], run_at: 'document_idle' })
  saarthiWrite(path, JSON.stringify(manifest, null, 2))
  saarthiCopy('extension/orbContent.js', 'dist-extension/orbContent.js')
}

// Phase 2C: ensure the dialogue helper ships with every rebuild.
saarthiCopy('extension/shoppingDialogueCore.js', 'dist-extension/shoppingDialogueCore.js')
saarthiCopy('extension/audioVad.js', 'dist-extension/audioVad.js')
