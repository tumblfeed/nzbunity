import { defineBackground } from '#imports';
import { Client } from '~/Client';
import { Logger, LogStorage } from '~/logger';
import { NotificationPrefix, showCompletionNotification } from '~/notifications';
import { getOptions, DefaultOptions, DownloaderType, watchOptions } from '~/store';
import { setMenuIcon } from '~/utils';
// Chrome won't run alarms more often than every 30 seconds
const MIN_ALARM_SECONDS = 30;
const REFRESH_ALARM = 'refresh';
/**
 * Schedule an alarm to refresh the queue. The client's own timer stops when the
 * service worker is stopped (MV3 does that after ~30s idle); alarms wake it, so
 * queue status and completion notifications keep going.
 * @param {number} [refreshRate] Seconds, defaults to the RefreshRate option
 */
async function scheduleRefreshAlarm(refreshRate) {
  refreshRate ??= (await getOptions()).RefreshRate;
  const seconds = Math.max(refreshRate || DefaultOptions.RefreshRate, MIN_ALARM_SECONDS);
  // Replaces any existing alarm of the same name
  await browser.alarms.create(REFRESH_ALARM, {
    delayInMinutes: seconds / 60,
    periodInMinutes: seconds / 60,
  });
}
export default defineBackground(() => {
  const logger = new Logger('Background');
  logger.debug(`Background running ${browser.runtime.id}`);

  // Listen first thing, so the alarm that woke the service worker is handled
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== REFRESH_ALARM) return;
    // Waking up starts the client, which refreshes; skip if that just happened
    Client.getInstance().refreshIfStale(5000);
  });

  // Recreate the alarm only when missing, so restarts don't keep pushing it back
  browser.alarms.get(REFRESH_ALARM).then((alarm) => {
    if (!alarm) scheduleRefreshAlarm();
  });

  // Apply refresh rate changes to the timer and the alarm
  watchOptions({
    RefreshRate(newValue) {
      Client.getInstance().start();
      scheduleRefreshAlarm(newValue);
    },
  });

  // Handle commands
  browser.commands.onCommand.addListener((command, tab) => {
    switch (command) {
      case 'toggle-queue': {
        const client = Client.getInstance();
        client.getDownloader().then(() => {
          if (client.isDownloading()) {
            client.pauseQueue();
          } else {
            client.resumeQueue();
          }
        });
        break;
      }
      case 'open-web-ui':
        Client.getInstance().openWebUI();
        break;
      case 'activate-newznab':
        getOptions().then((options) => {
          if (tab.id && (options.EnableNewznab ?? DefaultOptions.EnableNewznab)) {
            browser.scripting.executeScript({
              target: { tabId: tab.id },
              files: ['content-scripts/newznab.js'],
            });
            browser.scripting.insertCSS({
              target: { tabId: tab.id },
              files: ['content-scripts/newznab.css'],
            });
          }
        });
        break;
    }
  });

  // Listen for messages from  content scripts
  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    // console.log('onMessage', message, sender);
    for (const [key, data] of Object.entries(message)) {
      try {
        switch (key) {
          case 'log':
            LogStorage.add(data.entry, ...(data.dump ?? [])).then(sendResponse);
            break;
          case 'getLog':
            LogStorage.get().then(sendResponse);
            break;
          case 'clearLog':
            LogStorage.clear().then(sendResponse);
            break;
          case 'addUrl':
            if (!data.url)
              return sendResponse({ success: false, error: 'No URL provided' });
            Client.getInstance()
              .ready()
              .then((client) => client.addUrl(data.url, data.options ?? {}))
              .then(sendResponse)
              .catch((err) => {
                console.error('Error in addUrl', err);
                sendResponse({ success: false, error: err?.message || String(err) });
              });
            break;
          case 'addFile':
            if (!data.filename || !data.content)
              return sendResponse({
                success: false,
                error: 'No filename or content provided',
              });
            Client.getInstance()
              .ready()
              .then((client) =>
                client.addFile(data.filename, data.content, data.options ?? {}),
              )
              .then(sendResponse)
              .catch((err) => {
                console.error('Error in addFile', err);
                sendResponse({ success: false, error: err?.message || String(err) });
              });
            break;
          default:
            throw Error(`Unknown message: ${key}`, data);
        }
      } catch (err) {
        console.warn(err);
        LogStorage.add(
          {
            group: 'Background',
            level: 'error',
            message: `Unknown message: ${key}`,
          },
          data,
        );
      }
    }
    return true;
  });

  // Watch for changes to status and set the menu icon
  Client.getInstance().addRefreshListener((client) => {
    if (client.isDownloading()) {
      // Set the icon based on the downloader type
      setMenuIcon(
        client.type === DownloaderType.SABnzbd ? 'orange' : 'green',
        `${client.status} (${client.name})`,
        client.queue.length > 0 ? client.queue.length.toString() : undefined,
      );
    } else {
      setMenuIcon('inactive', client.status);
    }
  });

  // Show a browser notification when a download completes or fails
  Client.getInstance().addCompletionListener(async (item, success) => {
    const { EnableNotifications } = await getOptions();
    if (!EnableNotifications) return;
    const notificationId = await showCompletionNotification(item, success);
    logger.debug(`Notification: ${notificationId}`, item, success);
  });

  // Clicking a notification opens the downloader's web UI
  browser.notifications.onClicked.addListener((notificationId) => {
    if (notificationId.startsWith(NotificationPrefix)) {
      Client.getInstance().openWebUI();
      browser.notifications.clear(notificationId);
    }
  });
});
