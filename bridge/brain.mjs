/**
 * JARVIS's permanent memory: a folder of Markdown notes.
 *
 * Every session starts empty, and sessions are thrown away often — a stalled
 * turn, a reload, a long pause. What should outlive them lives here instead, as
 * plain files the user can read and correct. The folder is laid out as an
 * Obsidian vault (one note per subject, [[links]] between them), so opening it
 * in Obsidian gives a browsable graph of what JARVIS knows; nothing here needs
 * Obsidian to work.
 *
 * Profile.md is the one note read in full at the start of every session: who
 * the user is and how they like things done. Everything else is looked up with
 * the file tools when a question calls for it, so the vault can grow without
 * every turn paying for it.
 */

import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve as resolvePath } from 'node:path'

export const PROFILE = 'Profile.md'

/** The profile is injected into every turn; past this it is cut, not dropped. */
const PROFILE_CAP = 8000

/**
 * Where the brain lives: JARVIS_BRAIN, else "Jarvis Brain" in the user's
 * Documents folder — the OneDrive one when Windows has moved Documents there,
 * which also gives the notes a backup and a way onto a phone.
 */
export function brainDir(env = process.env) {
  if (env.JARVIS_BRAIN) return resolvePath(env.JARVIS_BRAIN)
  const docs =
    [env.OneDrive && join(env.OneDrive, 'Documents'), join(homedir(), 'Documents')]
      .filter(Boolean)
      .find((d) => existsSync(d)) ?? join(homedir(), '.jarvis')
  return join(docs, 'Jarvis Brain')
}

/**
 * Create the folder and a starting profile, leaving anything already there.
 *
 * Never throws: memory is worth having, not worth refusing to start over. A
 * folder that cannot be created or written (a locked or offline OneDrive, a
 * read-only Documents) comes back as `{ readable, writable: false, error }`,
 * and JARVIS runs without saving — or without memory at all if it cannot even
 * be read.
 */
export function ensureBrain(dir) {
  try {
    mkdirSync(dir, { recursive: true })
    const profile = join(dir, PROFILE)
    if (!existsSync(profile)) {
      writeFileSync(
        profile,
        '# Profile\n\n' +
          'What JARVIS knows about the user and how they like things done.\n' +
          'Read at the start of every session. Edit freely.\n\n' +
          '## About\n\n## Preferences\n\n## Ongoing\n',
      )
    }
    accessSync(dir, constants.W_OK)
    return { readable: true, writable: true, error: null, profileError: profileProblem(profile) }
  } catch (err) {
    let readable = false
    try {
      accessSync(dir, constants.R_OK)
      readable = statSync(dir).isDirectory()
    } catch {
      /* not even readable */
    }
    return {
      readable,
      writable: false,
      error: err,
      profileError: readable ? profileProblem(join(dir, PROFILE)) : null,
    }
  }
}

/** Why the profile cannot be read, or null when it can (or does not exist). */
function profileProblem(path) {
  try {
    if (existsSync(path)) accessSync(path, constants.R_OK)
    return null
  } catch (err) {
    return err
  }
}

/**
 * The profile's text: '' when there is none, null when it exists but could not
 * be read. The two must not look alike — an unreadable profile presented as an
 * empty one tells him he knows nothing about the user, which is not true.
 */
export function readProfile(dir) {
  try {
    const text = readFileSync(join(dir, PROFILE), 'utf8').trim()
    return text.length > PROFILE_CAP
      ? text.slice(0, PROFILE_CAP) + '\n[profile truncated]'
      : text
  } catch (err) {
    return err?.code === 'ENOENT' ? '' : null
  }
}

/**
 * The memory section of the system prompt, built fresh for each session so a
 * note saved in one conversation is known in the next.
 */
export function brainPrompt(dir, { allowWrites = false, available = true } = {}) {
  if (!available) {
    return `Your memory:
- Your permanent memory (${dir}) could not be opened this session, so nothing
  from earlier conversations is known and nothing can be saved. If asked to
  remember something, say so plainly.
`
  }
  const profile = readProfile(dir)
  return `Your memory:
- You have a permanent memory: a folder of Markdown notes at ${dir}. It is an
  Obsidian vault the user can open and edit. Conversations are forgotten; the
  notes are not.
- ${PROFILE} holds what matters most about the user. Its current contents are
  below. Other notes cover one subject each — a person, a project, a place, a
  recurring task. Search the folder with Grep or Glob when a question might
  touch something you were told before, and read the note before answering.
${
  allowWrites
    ? `- Save what is worth keeping, without being asked: facts about the user, their
  people, projects, preferences, decisions, and anything they ask you to
  remember. Not small talk, not what you can look up again, never passwords,
  codes or keys.
- Update the note that already covers a subject rather than starting a second
  one. Durable facts about the user go in ${PROFILE}; everything else in a note
  named for its subject, linked from related notes with [[Note name]].
- Write notes in the language the user speaks to you. Keep them short and
  factual, and add the date when something may change.
- Saving is silent. At most say "Noted." Never read a note's path aloud.
`
    : `- Memory is read-only in this mode. If asked to remember something, say it
  cannot be saved until write access is enabled.
`
}
Current ${PROFILE}:
<profile>
${
  profile === null
    ? '(could not be read this session — what is in it is unknown, not empty; do not overwrite it)'
    : profile || '(empty)'
}
</profile>

`
}
