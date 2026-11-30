import type { EvalNote } from '../types'
import { chineseNotes } from './chinese'
import { extraNotes } from './extra'
import { lifeNotes } from './life'
import { longNotes } from './long'
import { peopleNotes } from './people'
import { workNotes } from './work'

export const corpus: EvalNote[] = [
  ...workNotes,
  ...lifeNotes,
  ...peopleNotes,
  ...extraNotes,
  ...longNotes,
  ...chineseNotes,
]
