import { defineContentScript } from '#imports';
import { Content } from '~/Content';
import '~/assets/content.css';
export default defineContentScript({
  matches: ['*://*.nzb.life/*', '*://*.nzb.su/*'],
  main(ctx) {
    new NZBLifeContent(ctx);
  },
});
class NZBLifeContent extends Content {
  get id() {
    return 'nzblife';
  }

  /**
   * @override
   * @returns {Array<'uid' | 'apikey'>}
   */
  get requiredCredentials() {
    return ['uid', 'apikey'];
  }

  get useLightTheme() {
    return true;
  }

  // The site's links became absolute in its redesign, so match on path, not prefix
  get rssParams() {
    const rssUrl =
      document
        .querySelector('link[type="application/rss+xml"][href*="/rss?"]')
        ?.getAttribute('href') || '';
    return new URL(rssUrl, window.location.origin).searchParams;
  }

  get uid() {
    return this.rssParams.get('i') || '';
  }

  get apikey() {
    return this.rssParams.get('r') || '';
  }

  /**
   * Main category from a row's category link, eg. "Browse Movies > Foreign" => "Movies"
   * @param {Element} el Any element in the row
   */
  getRowCategory(el) {
    const catLink = /** @type {HTMLElement | null | undefined} */ (
      el.closest('.row')?.querySelector('.category-col a, a[href*="/browse?t"]')
    );
    const title = catLink?.dataset.originalTitle || catLink?.getAttribute('title') || '';
    return title.replace(/^Browse /, '').match(/^(\w+)/)?.[1] ?? '';
  }

  getNzbUrl(id) {
    return `${window.location.origin}/getnzb/${id}.nzb?i=${this.uid}&r=${this.apikey}`;
  }

  async ready() {
    // warn on missing parms
    this.debug(`[NZB Unity] ready()`, { uid: this.uid, apikey: this.apikey });
    if (!this.uid) console.warn(`[NZB Unity] Unable to find username`);
    if (!this.apikey) console.warn(`[NZB Unity] Unable to find apikey`);
  }

  initializeLinks = () => {
    // Create direct download links on individual items. Accounts without VIP get
    // a "Get VIP" link instead of a download link, so those rows get nothing.
    for (const el of document.querySelectorAll('a[href*="/getnzb/"]')) {
      const a = el;
      const [, id] = a.href.match(/\/getnzb\/(\w+)/i) ?? [, ''];
      const url = this.getNzbUrl(id);

      const category = this.getRowCategory(a);
      if (this.replaceLinks) {
        this.bindAddUrl(a, url, category);
      } else {
        if (window.location.pathname.startsWith('/details')) {
          const button = this.createAddUrlButton({
            url,
            category,
            buttonOptions: {
              styles: {
                margin: '0 0.5em 0 0',
              },
            },
          });
          a.closest('.btn-group')?.insertAdjacentElement('beforebegin', button);
        } else {
          const link = this.createAddUrlLink({
            url,
            category,
            linkOptions: {
              styles: {
                margin: '0 0.5em 0 0',
              },
            },
          });
          a.insertAdjacentElement('beforebegin', link);
        }
      }
    }

    // Create download all buttons
    for (const el of document.querySelectorAll('.nzb_multi_operations_download')) {
      const button = this.createButton({
        styles: {
          margin: '0.2em',
          padding: '6px 10px 6px 26px',
        },
      });
      button.addEventListener('click', async (e) => {
        e.preventDefault();
        this.addUrlsFromElementsAndNotify(
          button,

          // Get all the checked checkboxes
          document.querySelectorAll('#browsetable .nzb_check:checked'),

          // Get the ID from each checkbox
          (el) => el.value,

          // Get the category from the checkbox's row
          (el) => this.getRowCategory(el),
        );
      });
      el.closest('.nzb_multi_operations')?.prepend(button);
    }
  };
}
