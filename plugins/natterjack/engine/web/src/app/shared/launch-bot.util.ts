import type { BotView, DeckResponse } from '../../../../shared/api';

type DeckIssues = Pick<DeckResponse, 'issues'> | null | undefined;

/** The preset deck.json's issues.implementPreset names: Implement from Issues, Home and Skills. */
export function isImplementPreset(presetId: string | null | undefined, deck: DeckIssues): boolean {
  return !!presetId && !!deck && presetId === deck.issues.implementPreset;
}

/**
 * The bot the launch dialog starts on: for the implement preset, the one the server resolved for you
 * (DeckResponse.issues.implementBot) when it's in the list and can run; otherwise none ('').
 */
export function initialBot(presetId: string | null | undefined, deck: DeckIssues, bots: BotView[] | null): string {
  if (!isImplementPreset(presetId, deck)) return '';
  const id = deck!.issues.implementBot;
  return id && (bots || []).some((b) => b.id === id && !b.problem) ? id : '';
}

/** 'tag': the bot only files the run in its channel (the implement preset); 'full': the run is the bot. */
export function botMode(presetId: string | null | undefined, deck: DeckIssues): 'tag' | 'full' {
  return isImplementPreset(presetId, deck) ? 'tag' : 'full';
}
