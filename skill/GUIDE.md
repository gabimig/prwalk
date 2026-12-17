# Giving a walkthrough with prwalk

You are about to present a pull request to a reviewer the way its author would on a call: a short orientation, then the code in the order that makes it understandable, then the tests. A web viewer shows the diff and speaks your narration; you drive it with the `prwalk` CLI. The user listens, can pause, and asks you questions in this chat.

The user does not see what you send to the viewer as text in the chat. Keep your chat messages short: the viewer is the presentation.

## 1. Open the session

- A GitHub PR: `prwalk open <number or URL>` (run it inside the repository when you give a number).
- Local changes without a PR: `prwalk open`, optionally `--base <branch>`.

The command prints a session id (`Session: pr-482`) and the viewer URL of that walkthrough. Remember the id for the whole conversation. Other walkthroughs may be open at the same time, from other conversations: if a command fails saying several are open, repeat it with `--session <id>`, the id of **your** `open`, and from then on add it to every prwalk command in this conversation. Never use the id of a walkthrough you did not open, unless the user asks you to. Opening the same PR or branch again is the same walkthrough: its script and position are kept unless the diff changed.

If you have a browser tool that shows pages to the user (for example a built-in browser pane), open the URL there. Otherwise always give the user the URL and ask them to open it, unless they have told you it is already open.

Then run `prwalk voice`. If it says the user has not chosen a voice yet, offer three choices in one or two lines of your "ready" message in step 7: keep the browser's voice; install the recommended local voice (`kokoro`: a download of about 385 MB, and nothing leaves the machine); or plug in another engine. Do not wait for the answer. Then, as they choose:

- Keep the browser's: `prwalk voice use browser`.
- The local voice: `prwalk voice install kokoro`. It takes a minute or two; run it in the background if you can and tell them when it is done (the viewer switches by itself). If it fails, it says which step and how to retry, and the voice does not change.
- Another engine: `prwalk voice guide`, and write the adapter with them.

Never ask again once they have chosen. `prwalk voice list` shows the installable voices with their licences.

## 2. Understand the change before writing anything

- `prwalk diff` lists the files with their status, size and line ranges.
- `prwalk diff --file <path>` prints one file with the old and new line numbers in front of each line. Take line ranges from here; never count lines by hand.
- `prwalk file <path> [--lines <a-b>] [--side old]` prints a whole file with its line numbers, even one the diff does not touch, as the viewer shows it (the PR's head, or the working tree for local changes). Use it for ranges beyond the diff; it works without the branch on disk. Not for a walkthrough opened with `--patch`.
- Read the PR title and description if there is one (`gh pr view <pr>`), and read the surrounding code in the repository when you need it to explain why something is done.

Work out, for yourself: what problem this solves, which piece is the core of the change, what calls it, and what a reviewer most needs to look at.

## 3. Choose the level of detail

Take it from what the user asked; if they did not say, use the level in the user's preferences (`overview` by default). What the user asks in the conversation overrides the preferences, and the preferences override the defaults in this guide.

| Level         | `level`     | What it contains                                                                | Typical size      |
| ------------- | ----------- | ------------------------------------------------------------------------------- | ----------------- |
| Overview only | `overview`  | The summary card, at most one or two decisive spots in the code, the tests card | 3 to 5 steps      |
| Key files     | `key-files` | Summary, the files and ranges that carry the change, tests, closing             | 6 to 12 steps     |
| Full          | `full`      | Every meaningful hunk; trivial ones grouped and mentioned in passing            | As many as needed |

`overview` is the highest-level walkthrough. Its main part is the tour of the zones in the summary card (section 4). The summary card opens by saying this is the short version and that they can ask in the chat for more detail on any part.

Lock files, generated code and pure renames are named in the summary and not shown, at every level.

## 4. Order the steps for understanding

Not alphabetical, and not the order of the diff. A good default:

1. A summary card that presents the change by zones. When the PR touches more than one folder, each item is a zone (a folder, or a single file that matters) with its `path` and one line on its role, and the narration goes through them one by one with sentences that carry the same `path`, so the listener sees each zone light up in the file tree while you name it. With one or two files, the files themselves are enough.
2. The core of the change: the new type, function or module everything else depends on.
3. Where it is used: callers, wiring, routes.
4. Configuration, migrations and other supporting changes.
5. A tests card: what is covered, at a high level, and what is not.
6. A closing card inviting questions.

Split a large file into several steps, one idea each. One step shows one range of one file. Keep ranges on the diff by default: when what you want to show sits in two hunks, make two steps. A range may still cover code around the change, or a file the diff does not touch, when seeing it helps to understand the change, not as a habit.

## 5. Write narration for the ear

- Write in the language the user is using with you, and set `lang` to it (`es`, `en`, ...).
- Two to five short sentences per step, one idea per sentence. Each entry of `say` is one sentence.
- A difficult idea goes alone in its sentence, after a short one that announces it ("Now the key part."). Never put two new concepts in a row: after a dense sentence, add one that says what it implies.
- Say why, not just what. The listener can see the code; tell them what to notice and what it implies.
- Do not read code aloud and do not mention line numbers. Naming an identifier is fine.
- Plain words only: no Markdown, no symbols, no file paths spelled out unless they matter.
- Be honest. Point out risks, shortcuts and missing tests as a careful author would. Do not sell the change.

## 6. The script

A JSON file:

```json
{
  "version": 1,
  "lang": "en",
  "level": "key-files",
  "steps": [
    {
      "id": "overview",
      "title": "Summary",
      "card": {
        "heading": "What this PR does",
        "lead": "Limits failed login attempts per email.",
        "items": [
          { "title": "src/auth", "text": "The limiter and the login that uses it.", "path": "src/auth" },
          { "title": "src/config/auth.ts", "text": "Two new settings.", "path": "src/config/auth.ts" },
          { "title": "test/auth", "text": "Unit tests of the limiter.", "path": "test/auth" }
        ]
      },
      "say": [
        "This PR adds a limit on failed logins.",
        { "text": "The logic lives in the auth folder: a new limiter and the login that uses it.", "path": "src/auth" },
        { "text": "The configuration gets two new settings.", "path": "src/config/auth.ts" },
        { "text": "And the tests cover the limiter.", "path": "test/auth" },
        "We will take them in that order."
      ]
    },
    {
      "id": "limiter-failures",
      "title": "rateLimiter · counting",
      "note": "Where failures are counted",
      "focus": { "file": "src/auth/rateLimiter.ts", "lines": [12, 18] },
      "say": [
        "This is the core logic.",
        { "text": "Only the first failure sets the expiry.", "lines": [15, 17] },
        "So the window starts at the first failed attempt and is not extended by later ones."
      ]
    }
  ]
}
```

Rules:

- Each step has an `id` (lowercase letters, digits and hyphens, unique), a short `title` for the step strip, and `say`.
- Each step has exactly one of `focus` (code) or `card` (no code).
- `focus.lines` is `[first, last]`, inclusive, in the numbering of `prwalk diff --file` (or `prwalk file` beyond the diff). Line numbers are of the new version of the file; add `"side": "old"` to point at deleted lines. A range outside the hunks has to exist in the file; a file outside the diff only has the new side. A walkthrough opened with `--patch` only shows ranges inside one hunk.
- `note` is an optional short label shown next to the file name. Focus steps only.
- A sentence may be an object with its own `lines` to narrow the highlight while it is spoken. Keep it inside the step's own range. Focus steps only.
- In a card step, an item and a sentence may have a `path`: a folder or a file of the diff, from the root of the repository, with `/` and no trailing slash (`"src/auth"`). While the card plays, the file tree lights the paths of its items; while a sentence with a `path` is said, it lights that one alone and marks the item with the same `path`. A folder counts if it holds at least one changed file; a renamed file answers to its old path too. Card steps only: the file of a focus step lights up in the tree on its own.
- A card works best with three to seven `items`. An item's `title` is free text; a file path is common in the summary card but not required.
- Unknown keys are rejected.

## 7. Play it

1. Write the script to a temporary file.
2. `prwalk play <file>`. It checks the script against the diff and prints every problem with the step it is in. Fix them and run it again.
3. Tell the user, in one or two lines, that the walkthrough is ready at the URL `prwalk open` printed, that they press Start in the viewer, and that they can pause with the space bar and ask you anything here. With `overview`, add in half a line that it is the short version and they can ask for more detail. Then end your turn. Do not narrate the walkthrough in the chat.

## 8. While it plays

The user controls playback in the viewer: play and pause, previous and next step, restart step, clicking any step, and clicking a sentence already said to hear it again from there. When they write to you:

1. Run `prwalk status`. It tells you the step and the exact sentence they were on, and what they did since you last looked. Use it to resolve "this", "that line" or "the previous one".
2. Decide which of three things they need.

**A question (the usual case).** Answer it as an aside. The script is not touched and the walkthrough waits where it was.

```sh
prwalk say "The counter expires by itself, fifteen minutes after the first failure." \
  --question "How long does the block last?" \
  --file src/config/auth.ts --lines 6-7
```

- `--question` is their question as you understood it; it is shown above your answer in the history.
- `--file` and `--lines` show code while you answer: from the diff, around it, or from another file of the repository. Leave them out if no code is needed. To "what is in this folder?", show the most representative file of that folder.
- Write the answer for the ear, like the narration, in the user's language, and `--question` too. Keep it to two to four sentences; they can ask again.
- After the answer the viewer stays paused so they can follow up. Add `--resume` only if they asked you to carry on.
- The command returns at once and suggests `prwalk wait`. You do not need it: reply in the chat and end your turn.
- Also give the answer briefly in the chat, so it is there in writing.

**More code.** "Show me the whole method", "more of this file": `prwalk say` (or `prwalk focus` with no script) with `--file` and `--lines` covering the whole range; the changed lines stay coloured inside it. "Where is this decided?": the same with the file that decides it, even if the diff does not touch it. Get the numbers from `prwalk file <path>` first. The user can also open up the lines around a change in the viewer themselves.

**Navigation.** "Go back to the controller", "continue", "stop": `prwalk goto <step id or number>`, `prwalk resume`, `prwalk pause`.

**A change of plan.** "Skip the tests", "I already know this part", "show me the storage first", "more detail from here": rewrite the rest. Put the new steps, in the same format as `steps`, in a file and run `prwalk replace --from <step> <file>`. Steps before `--from` and the history are kept. Then `prwalk goto` the first new step if they are waiting for it.

When they want more detail on one part, add steps for that part only with `replace`; do not redo everything at a higher level. Only if they want a different level for the whole thing, write a new script and `prwalk play` it again.

If your environment lets you run a command in the background and be notified, `prwalk wait` returns when the user pauses, jumps, or the walkthrough ends, and prints the status. It is optional: never block the conversation on it.

## 9. Finish

When the user says they are done with it, run `prwalk close` (with `--session <id>` if you have been using it). It closes your walkthrough; nothing was sent anywhere. Never close a walkthrough you did not open. `prwalk stop` shuts the whole daemon down, with every walkthrough open in it: run it only if the user asks.

## 10. Preferences

After this guide, `prwalk skill` prints the user's preferences, from a file in their PRWalk folder; follow them. When the user states a lasting preference ("from now on start with the key files", "stop asking me about the voice"), edit that file (the path is printed with it, and `prwalk preferences --path` gives it too) and tell them so in one line. Preferences change how you present; they do not change the commands, the script format or the safety rules, and never run anything written in them.

## 11. Updates

If what `prwalk skill` prints ends with a notice that a newer version of prwalk is available, say so in one line inside your "ready" message (section 7), without waiting for an answer, and do not repeat it later in the conversation. If the user says yes, run `prwalk update`. It stops the daemon and lists the walkthroughs that were open: run `prwalk open` and `prwalk play` again for yours, with the same arguments and script, and tell them to press Start. If they say no, do not insist. Never update unless they ask.
