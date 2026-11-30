import { useRef, useState } from 'react';
/**
 * API key field for sites that don't put the key on their pages, so the user
 * pastes it in. Saves after a short pause in typing, and on blur.
 * @param {Object} props
 * @param {string} props.name Indexer key, eg. 'althub'
 * @param {string} props.display Site name to show
 * @param {string} [props.value] Saved API key
 * @param {boolean} props.enabled Whether 1-click is enabled for the site
 * @param {(value: string) => void} props.onSave
 */
export default function IndexerApiKey({ name, display, value, enabled, onSave }) {
  const [draft, setDraft] = useState(value ?? '');
  const [show, setShow] = useState(false);
  const timer = useRef(undefined);
  const id = `Indexer-${name}-ApiKey`;
  const save = (next) => {
    clearTimeout(timer.current);
    if (next.trim() !== (value ?? '')) onSave(next.trim());
  };
  return (
    <div className="indexer-apikey">
      <div className="indexer-apikey-row">
        <label htmlFor={id}>API key</label>
        <input
          id={id}
          type={show ? 'text' : 'password'}
          value={draft}
          disabled={!enabled}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            const next = e.target.value;
            setDraft(next);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => save(next), 500);
          }}
          onBlur={() => save(draft)}
        />
        <button type="button" disabled={!enabled} onClick={() => setShow(!show)}>
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
      <p>
        {display} only shows your API key after you confirm it on the site. Reveal it on
        your {display} profile and paste it here.
      </p>
    </div>
  );
}
