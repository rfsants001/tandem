const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tandem-smoke-'));
app.setPath('userData', root);
app.setAppPath(path.resolve(__dirname, '..'));
process.env.TANDEM_STEAM_ROOT = root;
require('../dist/main/main.cjs');
const timeout = setTimeout(() => app.exit(1), 25000);
app.on('browser-window-created', (_, win) => {
  const web = win.webContents;
  web.on('preload-error', () => app.exit(1));
  web.once('did-finish-load', async () => {
    const result = await web.executeJavaScript(`(async () => {
      const {workflow} = window.tandem;
      const diag = await workflow.diagnostic();
      document.querySelector('[data-screen="settings"]').click();
      return !window.require && document.querySelector('#usage-history') &&
        document.querySelector('#check-invite') && diag.includes('Catálogo') &&
        (await workflow.aiUsage()).calls === 0;
    })()`);
    clearTimeout(timeout);
    app.exit(result === true && BrowserWindow.getAllWindows().length === 1 ? 0 : 1);
  });
});
