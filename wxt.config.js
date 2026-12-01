import { defineConfig } from 'wxt';
// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  // Emits .wxt/eslint-auto-imports.json so eslint.config.js can declare the
  // WXT auto-import globals instead of hand-maintaining a stale list.
  imports: { eslintrc: { enabled: true } },
  zip: {
    // Docker test fixtures (downloader configs and downloads) aren't needed to
    // build the extension; keep them out of the store source zip.
    excludeSources: ['test/**'],
  },
  manifest: ({ browser }) => ({
    // Only what the code uses; stores reject unused permissions. activeTab +
    // scripting inject the Newznab script from the keyboard command;
    // tabs.create (open web UI) needs no permission.
    permissions: ['activeTab', 'alarms', 'notifications', 'scripting', 'storage'],
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          // The ID AMO assigned to the existing listing; don't change it.
          id: '{96586e48-b9a2-45dd-b1a1-54fa85a97c91}',
          // Nothing is collected or sent anywhere but the user's own downloader.
          data_collection_permissions: { required: ['none'] },
        },
      },
    }),
    commands: {
      _execute_action: {
        description: 'Open the popup',
        suggested_key: {
          default: 'Alt+Shift+U',
        },
      },
      'toggle-queue': {
        description: 'Toggle queue',
      },
      'open-web-ui': {
        description: 'Open downloader web UI',
      },
      'activate-newznab': {
        description: 'Add 1-click actions to the current Newznab page',
        // Not Alt+Shift+N: Chrome now uses that for Split View (#153)
        suggested_key: {
          default: 'Alt+Shift+Z',
        },
      },
    },
  }),
});
