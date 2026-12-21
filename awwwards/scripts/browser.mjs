// Generated from jury/scripts/browser.mjs by tests/_gen/build.py; edit there, not here.
// Resolve a Chromium for Playwright without forcing a download: bundled → any cached build →
// system Chrome/Edge. Requires `playwright` (or `playwright-core`) resolvable from the project.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const req = createRequire(path.join(process.cwd(), 'noop.js'));
async function loadPlaywright() {
  for (const name of ['playwright', 'playwright-core']) {
    try { return await import(req.resolve(name).replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:')); } catch {}
    try { return await import(name); } catch {}
  }
  console.error('Playwright not found. Run in the project: npm i -D playwright');
  process.exit(1);
}

function cachedChromes() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright'),
  ].filter(Boolean);
  const found = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root).filter((d) => /^chromium-\d+/.test(d)).sort().reverse()) {
      for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux64/chrome', 'chrome-linux/chrome',
        'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        const p = path.join(root, dir, rel);
        if (fs.existsSync(p)) found.push(p);
      }
    }
  }
  return found;
}

// The WebGL renderer string of a blank page; software GPUs (SwiftShader, llvmpipe, Basic Render) are flagged.
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i;
async function renderer(browser) {
  let page;
  try {
    page = await browser.newPage();
    const name = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
      if (!gl) return null;
      const x = gl.getExtension('WEBGL_debug_renderer_info');
      const name = gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      return name ? String(name) : null; // a lost context answers null
    });
    return { renderer: name, software: !name || SOFTWARE.test(name) };
  } catch { return { renderer: null, software: true }; } finally { await page?.close().catch(() => {}); }
}

// Real GPU first: the new headless ('chromium' channel) with the platform's ANGLE backend, then the
// other launches. A launch that only gets a software renderer is kept in case nothing better comes;
// --enable-unsafe-swiftshader keeps WebGL working on machines with no GPU. The winner carries
// `browser.gpu = { renderer, software }`. With `software`, the GPU is off and the first launch that works
// wins: the relaunch after a crash must not hit the same GPU again. A software launch with working WebGL beats
// one without (renderer null); when no GPU launch got WebGL at all, the GPU flags are dropped and it tries again.
export async function launch({ software = false } = {}) {
  const pw = await loadPlaywright();
  const chromium = pw.chromium || pw.default?.chromium;
  const angle = { win32: '--use-angle=d3d11', darwin: '--use-angle=metal' }[process.platform];
  const args = software ? ['--enable-unsafe-swiftshader', '--disable-gpu'] : ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-gpu', ...(angle ? [angle] : [])];
  const tries = [
    { channel: 'chromium' }, { channel: 'chrome' }, { channel: 'msedge' }, {},
    ...cachedChromes().map((executablePath) => ({ executablePath })),
  ];
  let soft = null;
  for (const opts of tries) {
    let browser;
    try { browser = await chromium.launch({ ...opts, args }); } catch { continue; }
    const gpu = browser.isConnected() ? await renderer(browser) : null;
    if (!gpu || !browser.isConnected()) { await browser.close().catch(() => {}); continue; }
    if (!gpu.software || software) { await soft?.close().catch(() => {}); return Object.assign(browser, { gpu }); }
    if (!soft || (soft.gpu.renderer === null && gpu.renderer !== null)) { await soft?.close().catch(() => {}); soft = Object.assign(browser, { gpu }); }
    else await browser.close().catch(() => {});
  }
  if (soft && soft.gpu.renderer === null && !software) { await soft.close().catch(() => {}); return launch({ software: true }); }
  if (soft) return soft;
  console.error('No Chromium found. Run: npx playwright install chromium');
  process.exit(1);
}
