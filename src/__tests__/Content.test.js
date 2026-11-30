import { describe, it, expect, vi, afterEach } from 'vitest';
import { Content } from '~/Content';

// Minimal stand-in for WXT's ContentScriptContext
const ctx = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  setInterval: (fn, ms) => setInterval(fn, ms),
  onInvalidated: () => () => {},
};

class TestContent extends Content {
  get id() {
    return 'abnzb'; // A key in DefaultIndexers, with no API key setting
  }

  get requiredCredentials() {
    return ['uid', 'apikey'];
  }

  getNzbUrl(id) {
    return `https://example.com/getnzb/${id}?i=${this.uid}&r=${this.apikey}`;
  }
}

// A site that takes a pasted API key (DefaultIndexers has ApiKey for it)
class PastedKeyContent extends TestContent {
  get id() {
    return 'althub';
  }
}

function makeContent({ uid = '', apikey = '', Class = TestContent } = {}) {
  const content = new Class(ctx);
  content._uid = uid;
  content._apikey = apikey;
  return content;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('Content credential guard', () => {
  it('reports which required credentials are missing', () => {
    expect(makeContent().missingCredentials()).toEqual(['uid', 'apikey']);
    expect(makeContent({ uid: '1' }).missingCredentials()).toEqual(['apikey']);
    expect(makeContent({ uid: '1', apikey: 'undefined' }).missingCredentials()).toEqual([
      'apikey',
    ]);
    expect(makeContent({ uid: '1', apikey: 'abc' }).missingCredentials()).toEqual([]);
  });

  it('requires nothing by default', () => {
    const content = makeContent();
    vi.spyOn(content, 'requiredCredentials', 'get').mockReturnValue([]);
    expect(content.missingCredentials()).toEqual([]);
  });

  it('does not send a URL with missing credentials, and says why', async () => {
    const send = vi.spyOn(browser.runtime, 'sendMessage');
    const content = makeContent({ uid: '1' });

    const res = await content.addUrl(content.getNzbUrl('x'));

    expect(send).not.toHaveBeenCalled();
    expect(res).toEqual({ success: false, error: expect.stringContaining('API key') });
    expect(document.querySelector('.NZBUnityToast')?.textContent).toContain('logged in');
  });

  it('shows one message for a batch of failed adds', async () => {
    vi.spyOn(browser.runtime, 'sendMessage');
    const content = makeContent();

    await Promise.all(['a', 'b', 'c'].map((id) => content.addUrl(content.getNzbUrl(id))));

    expect(document.querySelectorAll('.NZBUnityToast')).toHaveLength(1);
  });

  it('sends the URL when credentials are present', async () => {
    const send = vi
      .spyOn(browser.runtime, 'sendMessage')
      .mockResolvedValue({ success: true });
    const content = makeContent({ uid: '1', apikey: 'abc' });

    const res = await content.addUrl('https://example.com/getnzb/x?i=1&r=abc');

    expect(send).toHaveBeenCalledOnce();
    expect(res).toEqual({ success: true });
  });

  it('prefers an API key saved in options over one found on the page', () => {
    const content = makeContent({ uid: '1', apikey: 'from-page' });
    content.indexerOptions = { Display: 'altHUB', Enabled: true, ApiKey: 'from-options' };
    expect(content.apikey).toBe('from-options');

    content.indexerOptions.ApiKey = '';
    expect(content.apikey).toBe('from-page');
  });

  it('points to the options page when a site takes a pasted key', async () => {
    vi.spyOn(browser.runtime, 'sendMessage');
    const content = makeContent({ uid: '1', Class: PastedKeyContent });
    content.indexerOptions = { Display: 'altHUB', Enabled: true, ApiKey: '' };

    await content.addUrl(content.getNzbUrl('x'));

    expect(document.querySelector('.NZBUnityToast')?.textContent).toContain(
      'API key in the NZB Unity options',
    );
  });

  it('marks a bulk add as failed when any add fails', async () => {
    const content = makeContent();
    const button = document.createElement('button');
    const failure = vi.fn();
    button.addEventListener('nzb.failure', failure);

    await content.addUrlsFromElementsAndNotify(
      button,
      [document.createElement('input')],
      () => 'x',
      () => '',
      0,
    );
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(failure).toHaveBeenCalled();
  });
});
