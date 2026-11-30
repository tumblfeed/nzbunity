import { icons } from '~/assets';
import { DefaultNZBQueueItem } from '~/downloader';
// The background opens the downloader's web UI when one of these is clicked
export const NotificationPrefix = 'nzbunity-';

/**
 * Show a browser notification for a download that completed or failed.
 * @param {NZBQueueItem} item
 * @param {boolean} success
 * @param {string} [id]
 * @returns {Promise<string>} The notification id
 */
export async function showCompletionNotification(
  item,
  success,
  id = `${NotificationPrefix}${item.id || Date.now()}`,
) {
  await browser.notifications.create(id, {
    type: 'basic',
    iconUrl: success ? icons.icon_nzb_64_green : icons.icon_nzb_64_red,
    title: success ? 'Download Complete' : 'Download Failed',
    message: item.name || 'A download has finished.',
    // Second, dimmer line in the notification; used for the failure reason
    contextMessage: !success ? item.message || 'Unknown error' : undefined,
  });
  return id;
}

/**
 * Show a sample completion notification, eg. to check that the browser and OS
 * allow notifications from the extension.
 * @returns {Promise<string>} The notification id
 */
export async function showTestNotification() {
  return await showCompletionNotification(
    { ...DefaultNZBQueueItem, name: 'This is what a finished download looks like' },
    true,
    `${NotificationPrefix}test-${Date.now()}`,
  );
}
