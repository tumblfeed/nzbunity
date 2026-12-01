import { defineContentScript } from '#imports';
import { Content } from '~/Content';
import '~/assets/content.css';
import { icon_nzb_32_green } from '~/assets';
export default defineContentScript({
  matches: ['*://*.nzbfinder.ws/*'],
  main(ctx) {
    new NZBFinderContent(ctx);
  },
});
class NZBFinderContent extends Content {
  /** @type {WeakSet<HTMLAnchorElement>} */
  initializedListLinks = new WeakSet();

  get id() {
    return 'nzbfinder';
  }

  /**
   * @override
   * @returns {Array<'uid' | 'apikey'>}
   */
  get requiredCredentials() {
    return ['apikey'];
  }

  get isDetail() {
    return window.location.pathname.startsWith('/details');
  }

  get isList() {
    return !this.isDetail;
  }

  get uid() {
    return this.getMeta('user_id') ?? '';
  }

  get apikey() {
    return this.getMeta('api_token') ?? '';
  }

  getNzbUrl(id) {
    return `${this.getMeta('root_url') ?? window.location.origin}/api/v1/getnzb?id=${id}&r=${this.apikey}&utm_medium=nzbunity`;
  }

  isInList(link) {
    return link.closest('td') !== null;
  }

  getLinkContainer(link) {
    return (
      link.closest(this.isInList(link) ? 'tr' : 'article') ?? link.closest('#buttongroup')
    );
  }

  getFirstChild(container) {
    return container.querySelector(':scope > :first-child');
  }

  getCategory(link) {
    const cat =
      this.getLinkContainer(link)?.querySelector('#catname')?.textContent?.trim() || '';
    if (/^\w+$/.test(cat)) {
      // If the category is a single word, it's probably a sub-category
      // try to get the main category from the url
      const [, catMatch] =
        new RegExp(`/(\\w+)/${cat}`).exec(window.location.pathname) ?? [];
      if (catMatch) return `${catMatch} > ${cat}`;
    }
    return cat;
  }

  async ready() {
    // warn on missing parms
    this.debug(`[NZB Unity] ready()`, { uid: this.uid, apikey: this.apikey });
    if (!this.uid) console.warn(`[NZB Unity] Unable to find username`);
    if (!this.apikey) console.warn(`[NZB Unity] Unable to find apikey`);
  }

  initializeDetailLinks = () => {
    this.debug(`[NZB Unity] initializeDetailLinks()`);

    // V5
    // Create direct download links on individual items
    for (const el of document.querySelectorAll('a[href*="/getnzb?id="]')) {
      const a = el;
      const [, id] = a.getAttribute('href')?.match(/\/getnzb\?id=([\w-]+)/i) ?? [];
      if (!id) continue;
      const url = this.getNzbUrl(id);
      let category = this.getCategory(a);
      // Skip group links, now /browse/group/<name> (they were /browse/group?...)
      const catLink = document.querySelector(
        'table a[href*="/browse/"]:not([href*="/browse/group"])',
      );
      if (catLink) {
        category = catLink.innerText.trim();
      }
      if (this.replaceLinks) {
        this.bindAddUrl(a, url, category);
      } else {
        const link = this.createAddUrlLink({
          url,
          category,
          linkOptions: {
            className: 'NZBUnityIcon NZBUnityLink-custom',
          },
        });
        link.classList.add(...(this.getFirstChild(a)?.classList.values() ?? []));
        a.insertAdjacentElement('beforebegin', link);
        if (a.parentElement?.id === 'buttongroup') {
          // Info tab, side
          link.append(' NZB Unity');
          Object.assign(link.style, {
            backgroundPosition: '18px center',
            display: '',
            width: '',
            paddingLeft: '40px',
          });
          const linkImg = link.querySelector('& > img');
          if (linkImg) linkImg.style.margin = '0 5px 0 3px';
          this.getFirstChild(a)?.classList.remove('rounded-t-md');
        } else {
          // Similar tab, table.
          link.classList.add('align-bottom');
          link.style.margin = '0 0 2px 0';
        }
      }
    }
  };

  /**
   * Create direct download links on individual items within `root`.
   * @param {ParentNode} root
   */
  initializeListDownloadLinks(root) {
    // V5
    for (const a of root.querySelectorAll('a[href*="/getnzb?id="]')) {
      if (this.initializedListLinks.has(a)) continue;
      const [, id] = a.getAttribute('href')?.match(/\/getnzb\?id=([\w-]+)/i) ?? [];
      if (!id) continue;
      const url = this.getNzbUrl(id);
      let category = this.getCategory(a);
      this.initializedListLinks.add(a);
      if (this.replaceLinks) {
        this.bindAddUrl(a, url, category);
        continue;
      }
      const link = this.createAddUrlLink({
        url,
        category,
        linkOptions: {
          className: 'NZBUnityIcon NZBUnityLink-custom',
        },
      });
      link.classList.add(...(this.getFirstChild(a)?.classList.values() ?? []));

      // Covers only: list rows are left as they are (for now)
      if (!this.isInList(a)) {
        link.style.width = '40px';
        link.classList.add('align-bottom', 'h-full');
      }
      a.insertAdjacentElement('beforebegin', link);
      this.initializedListLinks.add(link);
    }
  }

  initializeListLinks = () => {
    this.debug(`[NZB Unity] initializeListLinks()`);
    // Series pages render an episode's releases when it is expanded
    if (/^\/series\/\d+\/?$/.test(window.location.pathname)) {
      this.ctx.addEventListener(
        document,
        'nzbfinder:viewseries:releases-rendered',
        (event) => {
          const panel = event.target;
          if (panel instanceof HTMLElement && panel.closest('[data-series-episode]')) {
            this.initializeListDownloadLinks(panel);
          }
        },
      );
    }
    this.initializeListDownloadLinks(document);

    // Create download all buttons
    for (const el of document.querySelectorAll('#multidownload')) {
      // Create a new wrapper div above the downloads div
      const wrapper = document.createElement('div');
      wrapper.setAttribute('id', 'nzbunity');
      el.parentElement?.parentElement?.prepend(wrapper, el);
      const button = this.createButton({
        className: 'NZBUnityButton-custom',
      });
      const img = document.createElement('img');
      img.src = icon_nzb_32_green;
      img.className = 'w-5 h-5';
      img.style.marginRight = '4px';
      button.replaceChildren(img);
      button.classList.add(...el.classList.values());
      button.addEventListener('click', async (e) => {
        e.preventDefault();
        this.addUrlsFromElementsAndNotify(
          button,

          // Get the checked checkboxes
          document.querySelectorAll('input[type="checkbox"][name="chk"]:checked'),

          // Get the ID from each checkbox
          (el) => el.value,

          // Get the category from each checkbox
          (el) => this.getCategory(el),
        );
      });

      // Add the new button to the wrapper element
      wrapper.append(button);

      // Add/remove classes on the original button
      el.classList.remove('rounded-l-md', 'border');
      el.classList.add('border-t', 'border-b', 'border-r');
    }
  };
}
