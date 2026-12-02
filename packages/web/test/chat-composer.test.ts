import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatComposer, type ChatComposerProps } from "../src/components/ChatComposer";
import { CHAT_EXAMPLES, type StrategySuggestion } from "../src/lib/sandboxChat";

const noop = () => undefined;

function markup(over: Partial<ChatComposerProps> = {}): string {
  const props: ChatComposerProps = {
    text: "",
    busy: false,
    example: CHAT_EXAMPLES[0],
    motionKey: 0,
    suggestions: [],
    activeIndex: 0,
    open: false,
    ghost: "",
    showNewChat: false,
    onText: noop,
    onSubmit: noop,
    onAcceptExample: noop,
    onPick: noop,
    onHighlight: noop,
    onDismiss: noop,
    onFocus: noop,
    onBlur: noop,
    onNewChat: noop,
    ...over,
  };
  return renderToStaticMarkup(createElement(ChatComposer, props));
}

describe("ChatComposer", () => {
  it("shows one example inside the empty input and a tap target, not a stack of chips", () => {
    const html = markup();
    expect(html).toContain("last 90 days");
    expect(html).not.toContain("10/30 MA cross");
    expect(html).not.toContain("20 bar lookback");
    expect(html).not.toContain("chips");
    expect(html).toContain("data-testid=\"chat-placeholder\"");
    expect(html).toContain("data-testid=\"chat-use-example\"");
    expect(html).toContain("Use example: Buy BTC when RSI &lt; 30, 2% stop, 4% take profit, last 90 days");
    expect(html).toContain("role=\"combobox\"");
    expect(html).toContain("aria-expanded=\"false\"");
  });

  it("lists matching strategies while there is text", () => {
    const suggestions: StrategySuggestion[] = [
      { id: "example-0", label: CHAT_EXAMPLES[0], kind: "example" },
      { id: "asset-btc", label: "BTC", kind: "phrase" },
    ];
    const html = markup({ text: "btc", open: true, suggestions, ghost: " rest", activeIndex: 0 });
    expect(html).toContain("role=\"listbox\"");
    expect(html).toContain("last 90 days");
    expect(html).toContain(">BTC<");
    expect(html).toContain("aria-selected=\"true\"");
    expect(html).toContain("chat-ghost");
    expect(html).not.toContain("chat-use-example");
    expect(html).not.toContain("chat-placeholder");
  });
});