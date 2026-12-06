# Quizzes and flashcards

Ask Pulpo to quiz you, or for practice questions or flashcards, and the reply can
include an interactive quiz. It works in every chat, with or without agent tools, on
web, desktop, and mobile. You can turn **Interactive quizzes** off in **Settings → Agent**
(or under **Personalization → Agent** on mobile) to stop Pulpo from instructing models to
generate interactive quizzes; existing quizzes and `.quiz` files still open normally.

## Taking a quiz

Pick an answer to lock it in. Pulpo marks it right or wrong and shows the explanation,
if the quiz has one. A question that says **Select all that apply** takes checkboxes: tick
every option you think is correct, then **Check answer** (**Check** on mobile). It counts as
right only when you pick all of the correct options and none of the others. **Show hint** reveals a hint before you answer. You can move on
without answering, and the numbered dots jump to any question. A dot turns green or red
once its question is answered.

After the last question, Pulpo shows your score. **Send results** puts your score and
every missed or skipped question into the composer, so you can ask about them; nothing is
sent until you send it. **Retake** clears your answers; on web, **Review answers** goes
back through them, and on mobile the dots under the score do.

Each question's options are shuffled, because models tend to put the correct answer
first. The order stays the same every time the quiz opens. Pulpo doesn't shuffle true/false
or yes/no pairs, or options that name others by letter ("A and C"). Options like "None of
the above" keep their place, and options that are all plain numbers are sorted from lowest
to highest.

**Flashcards** shows one card at a time; select a card to flip it. A quiz without its
own flashcards makes one from each question and its answer.

Answers are kept while the app stays open, but not saved with the chat.

## Saving a quiz

A quiz can be saved to Files as a `.quiz` file, or downloaded (web) or shared (mobile).
Opening a `.quiz` file in Files, or as a chat attachment, shows the quiz. In agent mode the
assistant can also write `.quiz` files in its workspace and attach them or save them to
Files.

## The `.quiz` format

A quiz is JSON. In a reply it sits in a fenced code block whose language is `quiz`; a
`.quiz` file holds the same JSON.

```json
{
  "version": 1,
  "title": "Chapter 1: Security basics",
  "questions": [
    {
      "prompt": "Which cipher is unconditionally secure?",
      "options": ["AES", "One-time pad", "RSA"],
      "answer": 1,
      "hint": "Think about the key length.",
      "explanation": "A truly random key as long as the message, used once."
    }
  ],
  "cards": [{ "front": "X.800", "back": "Attacks, mechanisms, and services" }]
}
```

- `answer` is the zero-based index of the correct option. Each question has 2 to 8
  options.
- For a question with more than one correct option, make `answer` a list of indexes, such
  as `[0, 2]`. The question asks the reader to select all that apply. A list always makes a
  select-all question, even one with a single index.
- Set `"shuffle": false` on a question to keep its options in the order written, such as
  steps in a sequence.
- `title`, `hint`, `explanation`, `shuffle`, `cards`, and `version` are optional. A quiz
  needs at least one question or card.
- Text may use Markdown and `$...$` math.

Pulpo skips questions or cards it can't use and shows the rest. A block with nothing
usable is shown as code. Up to 100 questions and 300 cards are shown.
