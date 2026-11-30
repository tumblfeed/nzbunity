import { defineContentScript } from '#imports';
import { Content } from '~/Content';
import '~/assets/content.css';
export default defineContentScript({
  matches: ['*://*.althub.co.za/*'],
  main(ctx) {
    new AlthubContent(ctx);
  },
});
class AlthubContent extends Content {
  get id() {
    return 'althub';
  }

  /**
   * @override
   * @returns {Array<'uid' | 'apikey'>}
   */
  get requiredCredentials() {
    return ['uid', 'apikey'];
  }

  /**
   * altHUB no longer puts the RSS link (with i= and r=) in the page head. The user
   * id is in an inline script now, and the API key only shows after the user
   * confirms on the site, so it comes from options (see Content.apikey).
   */
  readCredentials() {
    for (const script of document.querySelectorAll('script:not([src])')) {
      const [, uid] = script.textContent?.match(/\bUID\s*=\s*["'](\d+)["']/) ?? [];
      if (uid) {
        this._uid = uid;
        break;
      }
    }
    // Older layout: both in the RSS link in the head
    const rss = document.querySelector('head link[href^="/rss"]')?.getAttribute('href');
    if (rss) {
      this._uid ||= rss.match(/i=([0-9]+)/)?.[1] ?? '';
      this._apikey ||= rss.match(/r=([a-z0-9]+)/)?.[1] ?? '';
    }
  }

  getNzbUrl(id) {
    return `https://api.althub.co.za/getnzb/${id}?i=${this.uid}&r=${this.apikey}`;
  }

  async ready() {
    this.readCredentials();
    // warn on missing parms
    this.debug(`[NZB Unity] ready()`, { uid: this.uid, apikey: this.apikey });
    if (!this.uid) console.warn(`[NZB Unity] Unable to find username`);
    if (!this.apikey)
      console.warn(`[NZB Unity] No API key; set one in NZB Unity options`);
  }

  initializeLinks = () => {
    // Create direct download links on individual items
    for (const el of document.querySelectorAll('a[href^="/getnzb/"]')) {
      const a = el;
      const [, id] = a.getAttribute('href')?.match(/\/getnzb\/(\w+)/i) ?? [];
      if (!id) continue;
      const url = this.getNzbUrl(id);
      let category;
      if (window.location.pathname.startsWith('/details')) {
        // Detail page
        category = this.extractCategory(document.querySelector('a[href^="/browse?t="]'));
        if (this.replaceLinks) {
          this.bindAddUrl(a, url, category);
        } else {
          const link = this.createAddUrlButton({
            url,
            category,
            buttonOptions: {
              styles: { margin: '0' },
            },
          });
          a.parentElement?.append(link);
        }
      } else {
        // List page
        category = this.extractCategory(
          a.closest('div.row')?.querySelector('a[href^="/browse"]'),
        );
        if (this.replaceLinks) {
          this.bindAddUrl(a, url, category);
        } else {
          const link = this.createAddUrlLink({
            url,
            category,
            linkOptions: {
              styles: {
                position: 'absolute',
                right: '-5px',
                top: '0',
              },
            },
          });
          a.parentElement?.prepend(link);
        }
      }
    }

    // Create download all buttons
    for (const el of document.querySelectorAll('.nzb_multi_operations_download')) {
      const button = this.createButton({
        styles: { margin: '0 0.5em' },
      });
      button.addEventListener('click', async (e) => {
        e.preventDefault();
        this.addUrlsFromElementsAndNotify(
          button,

          // Get the checked checkboxes
          document.querySelectorAll('#nzb_multi_operations_form .nzb_check:checked'),

          // Get the ID from each checkbox
          (el) => el.value,

          // Get the category from each checkbox
          (el) =>
            this.extractCategory(
              el.closest('div.row')?.querySelector('a[href^="/browse"]'),
            ),
        );
      });
      const div = document.createElement('div');
      div.style.display = 'inline-block';
      div.style.verticalAlign = 'middle';
      div.append(button);
      el.closest('.nzb_multi_operations')?.prepend(div);
    }
  };
}
