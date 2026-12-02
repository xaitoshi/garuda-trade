import { useId, useRef, type KeyboardEvent } from "react";
import { reduceSuggestKey, splitMatch, type StrategySuggestion } from "../lib/sandboxChat";

export interface ChatComposerProps {
  text: string;
  busy: boolean;
  example: string;
  motionKey: number;
  suggestions: StrategySuggestion[];
  activeIndex: number;
  open: boolean;
  ghost: string;
  showNewChat: boolean;
  onText: (value: string) => void;
  onSubmit: () => void;
  onAcceptExample: () => void;
  onPick: (index: number) => void;
  onHighlight: (index: number) => void;
  onDismiss: () => void;
  onFocus: () => void;
  onBlur: () => void;
  onNewChat: () => void;
}

export function ChatComposer(props: ChatComposerProps) {
  const listId = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const activeId = `${listId}-opt-${props.activeIndex}`;

  const placeCaret = () => {
    requestAnimationFrame(() => {
      const el = field.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const next = reduceSuggestKey(
      { open: props.open, index: props.activeIndex, count: props.suggestions.length, text: props.text },
      e.key,
      e.shiftKey,
    );
    if (next.prevent) e.preventDefault();
    if (next.index !== props.activeIndex) props.onHighlight(next.index);
    if (next.dismiss) props.onDismiss();
    if (next.accept === "suggestion") {
      props.onPick(props.activeIndex);
      placeCaret();
    }
    if (next.accept === "example") {
      props.onAcceptExample();
      placeCaret();
    }
    if (next.submit) props.onSubmit();
  };

  return (
    <form
      className="chat-input"
      onSubmit={(e) => {
        e.preventDefault();
        props.onSubmit();
      }}
      onFocus={props.onFocus}
      onBlur={(e) => {
        const next = e.relatedTarget;
        if (!next || !e.currentTarget.contains(next)) props.onBlur();
      }}
    >
      <div className="chat-field">
        {props.ghost && props.text && (
          <div className="chat-ghost" aria-hidden="true">
            <span className="typed">{props.text}</span>
            <span className="rest">{props.ghost}</span>
          </div>
        )}
        {!props.text && (
          <p className="chat-ph" aria-hidden="true">
            <span key={props.motionKey} className="chat-ph-text" data-testid="chat-placeholder">
              {props.example}
              <span className="chat-tab-hint">Tab</span>
            </span>
          </p>
        )}
        <textarea
          ref={field}
          value={props.text}
          maxLength={1000}
          rows={2}
          placeholder=""
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={props.open}
          aria-controls={listId}
          aria-activedescendant={props.open ? activeId : undefined}
          aria-label="Describe a strategy"
          onChange={(e) => props.onText(e.target.value)}
          onKeyDown={onKeyDown}
          data-testid="chat-input"
        />
        {props.open && (
          <ul className="chat-suggest" id={listId} role="listbox" aria-label="Strategy suggestions" data-testid="chat-suggest">
            {props.suggestions.map((s, i) => (
              <li key={s.id} role="presentation">
                <button
                  type="button"
                  role="option"
                  id={`${listId}-opt-${i}`}
                  aria-selected={i === props.activeIndex}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => props.onHighlight(i)}
                  onClick={() => {
                    props.onPick(i);
                    placeCaret();
                  }}
                >
                  {splitMatch(s.label, props.text).map((part, n) =>
                    part.hit ? <mark key={n}>{part.text}</mark> : <span key={n}>{part.text}</span>,
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="cta-row">
        {!props.text.trim() && (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            disabled={props.busy}
            data-testid="chat-use-example"
            aria-label={`Use example: ${props.example}`}
            onClick={() => {
              props.onAcceptExample();
              placeCaret();
            }}
          >
            Use example
          </button>
        )}
        <button className="btn btn-fire btn-sm" type="submit" disabled={props.busy || !props.text.trim()} data-testid="chat-send">
          {props.busy ? "Running" : "Send"}
        </button>
        {props.showNewChat && (
          <button className="btn btn-ghost btn-sm" type="button" onClick={props.onNewChat}>
            New chat
          </button>
        )}
      </div>
    </form>
  );
}
