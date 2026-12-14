/** The spoken consent, word for word. It opens every video so the recording itself carries the parent's OK. */
export const consentLine = (fullName: string) => `Hi, I'm ${fullName.trim()}. I agree to EverThere making my avatar and voice for my children.`;

/** How long each prompt stays up. 14 lines at 9 seconds is a little over two minutes. */
export const TELEPROMPTER_LINE_SECONDS = 9;

/**
 * The script for the video: the consent line, then easy, warm prompts addressed to the child. No gendered words,
 * so it works for any parent. `childName` falls back to "your little one".
 */
export function teleprompterLines(fullName: string, childName?: string): string[] {
  const c = childName?.trim() || 'your little one';
  return [
    consentLine(fullName),
    `Say hello to ${c} the way you do every morning.`,
    `Tell ${c} how much you love them, in your own words.`,
    `Tell ${c} about your favourite thing you did together.`,
    `Tell ${c} what makes them special to you.`,
    `Tell ${c} about something that made you smile today.`,
    `Remind ${c} of a silly thing you both laugh about.`,
    `Tell ${c} what you hope they dream about tonight.`,
    `Say what you want ${c} to remember when they feel a bit sad or scared.`,
    `Tell ${c} about a place you can't wait to visit together.`,
    `Describe what you do when you miss ${c} during the day.`,
    `Tell ${c} about the best hug you ever had.`,
    `Tell ${c} what you're proud of them for.`,
    `Say goodnight to ${c} the way you always do.`,
    'Keep chatting about anything you like. Keep the smile going!',
  ];
}
