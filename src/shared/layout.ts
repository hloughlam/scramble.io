export type BoardSlot =
  | { type: "letter" }
  | { type: "frozen"; char: string };

export type BoardLayout = {
  letters: string[];
  slots: BoardSlot[];
};

export function layoutAnswer(answerDisplay: string): BoardLayout {
  const letters: string[] = [];
  const slots: BoardSlot[] = [];
  for (const char of [...answerDisplay]) {
    if (/\p{L}/u.test(char)) {
      letters.push(char);
      slots.push({ type: "letter" });
    } else {
      slots.push({ type: "frozen", char });
    }
  }
  return { letters, slots };
}

export function scrambleLetters(
  letters: string[],
  random: () => number = Math.random,
): string[] {
  const copy = [...letters];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const current = copy[i]!;
    copy[i] = copy[j]!;
    copy[j] = current;
  }
  return copy;
}
