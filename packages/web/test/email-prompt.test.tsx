/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/api";
import { EmailPrompt } from "../src/components/EmailPrompt";

const accountEmail = vi.fn();
const saveAccountEmail = vi.fn();
const dismissAccountEmailPrompt = vi.fn();

vi.mock("../src/lib/session", () => ({
  useSession: () => ({ signedIn: true, wallet: "DemoWallet1111111111111111111111111111111" }),
}));

vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      accountEmail: (...args: unknown[]) => accountEmail(...args),
      saveAccountEmail: (...args: unknown[]) => saveAccountEmail(...args),
      dismissAccountEmailPrompt: (...args: unknown[]) => dismissAccountEmailPrompt(...args),
    },
  };
});

describe("EmailPrompt save transition", () => {
  beforeEach(() => {
    accountEmail.mockReset();
    saveAccountEmail.mockReset();
    dismissAccountEmailPrompt.mockReset();
    accountEmail.mockResolvedValue({ email: null, promptDismissed: false, emailUpdatedAt: null });
    HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    cleanup();
  });

  it("reveals Email saved after a successful save, then Done closes the modal", async () => {
    saveAccountEmail.mockResolvedValue({
      email: "trader@garuda.markets",
      promptDismissed: false,
      emailUpdatedAt: Date.now(),
    });
    const user = userEvent.setup();
    render(<EmailPrompt />);

    await screen.findByTestId("email-prompt");
    expect(screen.getByRole("heading", { name: "Add your email" })).toBeTruthy();

    await user.type(screen.getByTestId("email-prompt-input"), "trader@garuda.markets");
    await user.click(screen.getByTestId("email-prompt-save"));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Email saved" })).toBeTruthy();
    });
    expect(screen.getByTestId("email-prompt-saved-address").textContent).toBe("trader@garuda.markets");
    expect(screen.getByTestId("email-prompt-done")).toBeTruthy();
    expect(screen.queryByTestId("email-prompt-input")).toBeNull();
    expect(saveAccountEmail).toHaveBeenCalledWith("trader@garuda.markets");

    await user.click(screen.getByTestId("email-prompt-done"));
    await waitFor(() => {
      expect(screen.queryByTestId("email-prompt")).toBeNull();
    });
  });

  it("stays on the form when the API rejects the email", async () => {
    saveAccountEmail.mockRejectedValue(new ApiError(400, "invalid_email", "Enter a valid email address."));
    const user = userEvent.setup();
    render(<EmailPrompt />);

    await screen.findByTestId("email-prompt");
    await user.type(screen.getByTestId("email-prompt-input"), "trader@garuda.markets");
    await user.click(screen.getByTestId("email-prompt-save"));

    await waitFor(() => {
      expect(screen.getByTestId("email-prompt-err").textContent).toBe("Enter a valid email address.");
    });
    expect(screen.getByRole("heading", { name: "Add your email" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Email saved" })).toBeNull();
    expect(screen.getByTestId("email-prompt-input")).toBeTruthy();
    expect(screen.queryByTestId("email-prompt-done")).toBeNull();
  });

  it("closes immediately on Skip for now without showing Email saved", async () => {
    dismissAccountEmailPrompt.mockResolvedValue({ email: null, promptDismissed: true, emailUpdatedAt: null });
    const user = userEvent.setup();
    render(<EmailPrompt />);

    await screen.findByTestId("email-prompt");
    await user.click(screen.getByTestId("email-prompt-skip"));

    await waitFor(() => {
      expect(screen.queryByTestId("email-prompt")).toBeNull();
    });
    expect(saveAccountEmail).not.toHaveBeenCalled();
    expect(dismissAccountEmailPrompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("heading", { name: "Email saved" })).toBeNull();
  });
});
