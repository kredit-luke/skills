import type { BotView, DeckResponse } from '../../../../shared/api';

type DeckIssues = Pick<DeckResponse, 'issues'> | null | undefined;

/** The server's default issues.implementPreset (deck.ts DEFAULT_ISSUES), used until the deck has loaded. */
const DEFAULT_IMPLEMENT_PRESET = 'implement';

/** The preset deck.json's issues.implementPreset names: Implement from Issues, Home and Skills. */
export function isImplementPreset(presetId: string | null | undefined, deck: DeckIssues): boolean {
  return !!presetId && presetId === (deck ? deck.issues.implementPreset : DEFAULT_IMPLEMENT_PRESET);
}

/**
 * The bot the launch dialog starts on: for the implement preset, the one the server resolved for you
 * (DeckResponse.issues.implementBot) when it's in the list and can run; otherwise none ('').
 */
export function initialBot(presetId: string | null | undefined, deck: DeckIssues, bots: BotView[] | null): string {
  if (!deck || !isImplementPreset(presetId, deck)) return '';
  const id = deck.issues.implementBot;
  return id && (bots || []).some((b) => b.id === id && !b.problem) ? id : '';
}

/** 'tag': the bot only files the run in its channel (the implement preset); 'full': the run is the bot. */
export function botMode(presetId: string | null | undefined, deck: DeckIssues): 'tag' | 'full' {
  return isImplementPreset(presetId, deck) ? 'tag' : 'full';
}

/**
 * The `botId` an implement launch sends: the picked bot, or '' (chose no bot) when the dialog showed
 * the bot field. Without the field nothing was chosen, so it's left out and the server saves nothing.
 */
export function tagBotId(picked: string, fieldShown: boolean): string | undefined {
  return picked || (fieldShown ? '' : undefined);
}
