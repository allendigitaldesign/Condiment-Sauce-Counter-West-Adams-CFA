import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ICONS } from '../icons';
import { SEASONAL_ITEMS } from '../items';
import { setSeasonal, type CounterState } from '../store';

type Props = {
  state: CounterState;
  onClose(): void;
};

/**
 * One switch per seasonal item, opened from the header. On puts the item's
 * tile in the Seasonal section on every device; off takes it away again.
 *
 * A switch moves only once the Sheet has agreed, so what it shows is always
 * what every other device shows.
 */
export function SeasonalPanel({ state, onClose }: Props) {
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);

  async function flip(id: string, on: boolean) {
    setSaving(id);
    setError(null);
    setError(await setSeasonal(id, on));
    setSaving(null);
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
    error !== null
      ? `That didn't save. ${error} Try again in a moment.`
      : state.seasonal !== null
        ? null
        : connected
          ? "The Google Sheet's script needs updating before this will work: paste in the new Code.gs and deploy it as a new version (README, Step 2)."
          : 'Waiting for the Google Sheet to connect.';

  return createPortal(
    <div
      className="pad-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        className="pad"
        role="dialog"
        aria-modal="true"
        aria-label="Seasonal items"
        tabIndex={-1}
      >
        <div className="pad-head">
          <span className="pad-title">Seasonal items</span>
          <button type="button" className="pad-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <p className="seasonal-help">
          Switch an item on to add it to the counter, or off to remove it. This changes every
          iPad.
        </p>
        {SEASONAL_ITEMS.map((item) => {
          const on = state.seasonal?.includes(item.id) ?? false;
          return (
            <button
              type="button"
              key={item.id}
              className="seasonal-row"
              role="switch"
              aria-checked={on}
              aria-label={item.label}
              disabled={state.seasonal === null || saving !== null}
              onClick={() => void flip(item.id, !on)}
            >
              <svg
                className="tile-icon"
                viewBox="0 0 64 64"
                aria-hidden="true"
                // Fixed drawings from src/icons.ts, never anything typed in.
                dangerouslySetInnerHTML={{ __html: ICONS[item.id] ?? '' }}
              />
              <span className="seasonal-name">{item.label}</span>
              <span className="seasonal-state">
                {saving === item.id ? 'Saving…' : on ? 'On' : 'Off'}
              </span>
              <span className="switch" aria-hidden="true" />
            </button>
          );
        })}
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
