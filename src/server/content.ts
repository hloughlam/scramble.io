export type Prompt = {
  id: string;
  answerDisplay: string;
};

export const DEFAULT_PROMPTS: Prompt[] = [
  { id: "dont-panic", answerDisplay: "Don't Panic" },
  { id: "hello-world", answerDisplay: "Hello World" },
  { id: "piece-of-cake", answerDisplay: "Piece of Cake" },
  { id: "break-the-ice", answerDisplay: "Break the Ice" },
  { id: "once-in-a-lifetime", answerDisplay: "Once in a Lifetime" },
  { id: "better-late-than-never", answerDisplay: "Better Late Than Never" },
  { id: "hold-your-horses", answerDisplay: "Hold Your Horses" },
  { id: "spill-the-beans", answerDisplay: "Spill the Beans" },
  { id: "bite-the-bullet", answerDisplay: "Bite the Bullet" },
  { id: "under-the-weather", answerDisplay: "Under the Weather" },
  { id: "on-cloud-nine", answerDisplay: "On Cloud Nine" },
  { id: "hit-the-road", answerDisplay: "Hit the Road" },
  { id: "keep-it-simple", answerDisplay: "Keep It Simple" },
  { id: "out-of-the-blue", answerDisplay: "Out of the Blue" },
  { id: "cool-as-a-cucumber", answerDisplay: "Cool as a Cucumber" },
  { id: "cut-to-the-chase", answerDisplay: "Cut to the Chase" },
  { id: "a-stones-throw", answerDisplay: "A Stone's Throw" },
  { id: "the-ball-is-in-your-court", answerDisplay: "The Ball is in Your Court" },
  { id: "a-blessing-in-disguise", answerDisplay: "A Blessing in Disguise" },
  { id: "the-quick-brown-fox", answerDisplay: "The Quick Brown Fox" },
];

export type PromptSampler = {
  next(usedIds: readonly string[]): Prompt;
};

export function createPromptSampler(
  prompts: readonly Prompt[] = DEFAULT_PROMPTS,
  random: () => number = Math.random,
): PromptSampler {
  return {
    next(usedIds) {
      const remaining = prompts.filter((prompt) => !usedIds.includes(prompt.id));
      const pool = remaining.length > 0 ? remaining : prompts;
      const index = Math.floor(random() * pool.length);
      return pool[index] ?? prompts[0]!;
    },
  };
}
