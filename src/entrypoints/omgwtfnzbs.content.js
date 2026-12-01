import { defineContentScript } from '#imports';
import { Content } from '~/Content';
import '~/assets/content.css';
import { getQueryParam } from '~/utils';
export default defineContentScript({
  matches: ['*://*.omgwtfnzbs.org/*'],
  main(ctx) {
    new OmgwtfnzbsContent(ctx);
  },
});
class OmgwtfnzbsContent extends Content {
  get id() {
    return 'omgwtfnzbs';
  }

  /**
   * @override
   * @returns {Array<'uid' | 'apikey'>}
   */
  get requiredCredentials() {
    return ['uid', 'apikey'];
  }

  get uid() {
    // Username is in an html comment that looks like:
    // <!---<extention_user>somebody</extention_user>-->
    const [, uid] =
      document.body.innerHTML.match(/<extention_user>(.*?)<\/extention_user>/) ?? [];
    return uid?.trim() ?? '';
  }

  get apikey() {
    // API key is in an html comment that looks like:
    // <!---<extention_api>deadbeefcafe1234</extention_api>-->
    const [, apikey] =
      document.body.innerHTML.match(/<extention_api>(.*?)<\/extention_api>/) ?? [];
    return apikey?.trim() ?? '';
  }

  getNzbUrl(id) {
    return `${window.location.protocol}//api.omgwtfnzbs.org/nzb/?user=${this.uid}&api=${this.apikey}&id=${id}`;
  }

  async ready() {
    // warn on missing parms
    this.debug(`[NZB Unity] ready()`, { uid: this.uid, apikey: this.apikey });
    if (!this.uid) console.warn(`[NZB Unity] Unable to find username`);
    if (!this.apikey) console.warn(`[NZB Unity] Unable to find apikey`);
  }

  initializeLinks = () => {
    this.debug(`[NZB Unity] initializeLinks()`);

    // Create direct download links (works for detail page as well)
    // I'm not a huge fan of matching against the download icon, but it works for this site without hitting multiple links in the same row.
    for (const el of document.querySelectorAll('img[src*="pics/dload"]')) {
      const a = el.closest('a[href*="send?"]');
      const [, id] = a.href.match(/id=(\w+)/i) ?? [];
      if (!id) continue;

      // Get the category
      let category;
      if (document.getElementById('category')) {
        // Short circuit if there is a category element (usually the details page)
        category = document.getElementById('category')?.textContent ?? '';
      } else if (window.location.pathname.match(/^\/trends/)) {
        // Trends page
        category =
          a.closest('li,tr')?.querySelector('.bmtip.cat_class')?.textContent ?? '';
      } else {
        // Everything else (usually the browse page)
        category =
          a.closest('li,tr')?.querySelector('[href^="/browse?cat"]')?.textContent ?? '';
      }

      // Either "Movies: HD" or "Movies HD", take the first word
      [, category] = category.match(/^(\w+)/) ?? [];
      const link = this.createAddUrlLink({
        url: this.getNzbUrl(id),
        category,
        linkOptions: {
          styles: { margin: '0 5px' },
        },
      });
      link.addEventListener('nzb.success', (e) => {
        const img = document.createElement('img');
        img.src = 'pics/downloaded.png';
        img.className = 'hastip';
        img.style.width = '13px';
        img.style.marginRight = '.25em';
        link.closest('tr')?.querySelector('a[href*="details"]')?.prepend(img);
      });
      if (this.replaceLinks) {
        a.replaceWith(link);
      } else {
        a.insertAdjacentElement('afterend', link);
      }
    }

    // Create download all buttons (uase of # in selector is not a mistake)
    for (const el of document.querySelectorAll('#browseDLButton')) {
      const button = this.createButton({
        styles: { padding: '6px 6px 6px 26px' },
      });
      button.addEventListener('click', async (e) => {
        e.preventDefault();
        this.addUrlsFromElementsAndNotify(
          button,

          // Get all the checked checkboxes
          document.querySelectorAll('.nzbt_row .checkbox:checked'),

          // Get the ID from each checkbox
          (el) => el.value,

          // Get the category from the checkbox
          (el) =>
            this.extractCategory(
              el.closest('li,tr')?.querySelector('[href^="/browse?cat"]'),
            ),
        );
      });
      el.insertAdjacentElement('beforebegin', button);
    }

    // Add dates to rows for convenience
    if (getQueryParam('view', 'list') === 'list') {
      for (const el of document.querySelectorAll('.nzbt_row > [data-sort]:last-child')) {
        let date = el.dataset.sort;
        if (date) {
          date = new Date(Number(date) * 1000).toDateString();
          const [, mm, dd, yy] = date.split(' ');
          const isCurYear = `${new Date().getFullYear()}` === yy;
          const container = el.querySelector('span');
          if (!container) continue;
          container.style.fontSize = '0.9em';
          container.textContent = `${mm} ${dd} ${isCurYear ? '' : yy} (${container.textContent})`;
        }
      }
    }
  };
}
