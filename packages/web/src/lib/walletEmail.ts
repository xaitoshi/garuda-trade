/** Show the post-sign-in email modal only when the owner has no saved address and has not skipped. */
export function shouldPromptForEmail(state: { email: string | null; promptDismissed: boolean } | null): boolean {
  return Boolean(state && state.email === null && !state.promptDismissed);
}

export const EMAIL_EVENT = "garuda-email";

export function notifyEmailChanged() {
  window.dispatchEvent(new Event(EMAIL_EVENT));
}
