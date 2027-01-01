import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { SeasonalChange } from '../backend';
import { iconFor } from '../icons';
import { SEASONAL_ITEMS, type Item } from '../items';
import { changeSeasonal, type CounterState } from '../store';

/** The same limit as cleanLabel in Code.gs: what fits on a tile. */
const MAX_NAME = 24;

type Props = {
  state: CounterState;
  onClose(): void;
};

/**
 * Opened from the header: a switch per seasonal item, and a way to add new
 * ones by name. On puts the item's tile in the Seasonal section on every
 * device; off takes it away again. Items added here can also be removed from
 * the list; the ones in src/items.ts can only be switched.
 *
 * Nothing here moves until the Sheet has agreed, so what it shows is always
 * what every other device shows.
 */
export function SeasonalPanel({ state, onClose }: Props) {
  const [view, setView] = useState<'list' | 'add' | { remove: Item }>('list');
  const [name, setName] = useState('');
  /** What is being saved: an item's id, or the view's own button. */
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);

  const own = state.ownItems ?? [];

  async function save(what: string, change: SeasonalChange): Promise<void> {
    setSaving(what);
    setError(null);
    const problem = await changeSeasonal(change);
    setSaving(null);
    setError(problem);
    if (!problem) {
      setView('list');
      setName('');
    }
  }

  function show(next: typeof view) {
    setError(null);
    setView(next);
  }

  function add(e: FormEvent) {
    e.preventDefault();
    if (name.trim() && !saving) void save('add', { addSeasonal: name.trim() });
  }

  useEffect(() => {
    dialog.current?.focus();
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const connected = state.status === 'live' || state.status === 'saving';
  const note =
    error ??
    (state.seasonal !== null && state.ownItems !== null
      ? null
      : connected
        ? `The Google Sheet's script needs updating before ${state.seasonal ? 'new items can be added' : 'this will work'}: paste in the new Code.gs and deploy it as a new version (README, Step 2).`
        : 'Waiting for the Google Sheet to connect.');

  const title =
    view === 'list' ? 'Seasonal items' : view === 'add' ? 'Add a seasonal item' : 'Remove item';

  return createPortal(
    <div
      className="pad-backdrop is-top"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        className="pad seasonal-panel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="pad-head">
          <span className="pad-title">{title}</span>
          <button type="button" className="pad-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        {view === 'list' && (
          <>
            <p className="seasonal-help">
              Switch an item on to add it to the counter, or off to take it off. This changes
              every iPad.
            </p>
            {[...SEASONAL_ITEMS, ...own].map((item) => {
              const on = state.seasonal?.includes(item.id) ?? false;
              return (
                <div className="seasonal-row" key={item.id}>
                  <button
                    type="button"
                    className="seasonal-switch"
                    role="switch"
                    aria-checked={on}
                    aria-label={item.label}
                    disabled={state.seasonal === null || saving !== null}
                    onClick={() => void save(item.id, { seasonal: { [item.id]: !on } })}
                  >
                    <svg
                      className="tile-icon"
                      viewBox="0 0 64 64"
                      aria-hidden="true"
                      // Fixed drawings from src/icons.ts, never anything typed in.
                      dangerouslySetInnerHTML={{ __html: iconFor(item.id) }}
                    />
                    <span className="seasonal-name">{item.label}</span>
                    <span className="seasonal-state">
                      {saving === item.id ? 'Saving…' : on ? 'On' : 'Off'}
                    </span>
                    <span className="switch" aria-hidden="true" />
                  </button>
                  {own.includes(item) && (
                    <button
                      type="button"
                      className="seasonal-remove"
                      aria-label={`Remove ${item.label} from the list`}
                      disabled={saving !== null}
                      onClick={() => show({ remove: item })}
                    >
                      Remove
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              className="button secondary seasonal-add"
              disabled={state.ownItems === null || saving !== null}
              onClick={() => show('add')}
            >
              + Add a new item
            </button>
          </>
        )}

        {view === 'add' && (
          <form onSubmit={add}>
            <label className="seasonal-help" htmlFor="seasonal-name">
              Type the sauce or condiment's name. It goes on every iPad and gets its own column
              in the Google Sheet.
            </label>
            <input
              id="seasonal-name"
              className="seasonal-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={MAX_NAME}
              placeholder="Peach Sauce"
              autoFocus
              autoComplete="off"
              autoCapitalize="words"
              enterKeyHint="done"
            />
            <div className="seasonal-actions">
              <button type="button" className="button secondary" onClick={() => show('list')}>
                Back
              </button>
              <button type="submit" className="button" disabled={!name.trim() || saving !== null}>
                {saving ? 'Adding…' : 'Add'}
              </button>
            </div>
          </form>
        )}

        {typeof view === 'object' && (
          <>
            <p className="seasonal-help">
              Remove <strong>{view.remove.label}</strong> from every iPad? Everything already
              counted stays in the Google Sheet, and adding the same name later brings it back.
            </p>
            <div className="seasonal-actions">
              <button type="button" className="button secondary" onClick={() => show('list')}>
                Keep it
              </button>
              <button
                type="button"
                className="button"
                disabled={saving !== null}
                onClick={() => void save('remove', { removeSeasonal: view.remove.id })}
              >
                {saving ? 'Removing…' : 'Remove'}
              </button>
            </div>
          </>
        )}

        {note && (
          <p className="seasonal-note" role="status">
            {note}
          </p>
        )}
      </div>
    </div>,
    document.body,
  );
}
