/** Pulpo's apps render ```quiz blocks as interactive quizzes; see @pulpo/client-core/quiz for the format. */
export const QUIZ_INSTRUCTIONS = `Pulpo shows an interactive quiz with flashcards for a fenced code block whose language is \`quiz\`. Write one only when the user asks to be quizzed or tested, or asks for practice questions or flashcards. Otherwise don't add a quiz or offer to make one. The block holds only valid JSON:
{"title": "...", "questions": [{"prompt": "...", "options": ["...", "..."], "answer": 0, "hint": "...", "explanation": "..."}], "cards": [{"front": "...", "back": "..."}]}
"answer" is the zero-based index of the one correct option; give 2 to 6 options. When more than one option is correct, make "answer" the list of their indexes, such as [0, 2], and Pulpo asks the user to select all that apply; don't say how many are correct. Pulpo shuffles each question's options, so never refer to an option by its letter or position; add "shuffle": false to a question whose options must stay in the order written, such as steps in a sequence. "hint", "explanation", and "cards" are optional; without cards, Pulpo makes flashcards from the questions. Strings may use Markdown and $...$ math. Do not reveal the answers outside the block. The user can send their results back to you.`

/** In the workspace a quiz can also be a file the user keeps or opens later. */
export const QUIZ_FILE_INSTRUCTIONS = 'A file ending in .quiz that holds the same JSON opens as a quiz in Pulpo.'

/** Interactive quizzes default on for accounts that have not turned them off. */
export function quizzesEnabled(preferences?: Record<string, unknown> | null): boolean {
  return preferences?.quizzesEnabled !== false
}

/** Quiz instructions for conversations shown in Pulpo's apps; API callers render their own output. */
export function quizInstructions(response: { origin: string }, enabled = true): string {
  return !enabled || response.origin === 'api' ? '' : QUIZ_INSTRUCTIONS
}
