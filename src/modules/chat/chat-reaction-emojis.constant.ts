/** Debe coincidir con la validación en ChatService.toggleReaction. */
export const ALLOWED_REACTION_EMOJI_LIST = [
  '👍',
  '❤️',
  '😂',
  '😮',
  '😢',
  '🔥',
  '👏',
  '🍻',
  '🎉',
  '💜',
] as const;

export const ALLOWED_REACTION_EMOJIS = new Set<string>(ALLOWED_REACTION_EMOJI_LIST);