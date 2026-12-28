/** Explicit prompt picks bypass command matching for the lifetime of the leading token. */
import type {
  InputTriggerSelection, InputTriggerSource, PickAction, PickOutcome, TriggerGuard, TriggerPosition,
} from '@deepseek-ai/dsh-client-input-trigger/client'
import { isSkill } from './candidate-policy.ts'

function leadingToken(text: string): string | undefined {
  return text.match(/\S+/u)?.[0]
}

/** One controller's prompt choice, independent of trailing arguments and menu visibility. */
export class ExplicitPrompt implements InputTriggerSelection {
  private token: string | undefined

  /**
   * Remember the result of a successful leading text edit.
   * @param source - Source whose edit the composer accepted.
   * @param position - Location of the picked token.
   * @param action - Only a settling pick can replace the choice.
   * @param outcome - Applied edit; only leading plain text sets or clears the token.
   */
  applied(source: InputTriggerSource, position: TriggerPosition, action: PickAction, outcome: PickOutcome): void {
    if (position === 'leading' && action === 'pick' && outcome && outcome !== 'handled' && 'text' in outcome) {
      const prompt = source.promptOnPick ?? isSkill(source)
      this.token = prompt ? leadingToken(outcome.text) : undefined
    }
  }

  /**
   * Expire a choice when another command takes ownership.
   * @param draft - Live draft; changing the leading token cancels the choice.
   * @param guard - A command claim also cancels the choice.
   */
  track(draft: string, guard: TriggerGuard): void {
    if (this.token !== undefined && (guard.tier === 'claimed' || leadingToken(draft) !== this.token)) {
      this.token = undefined
    }
  }

  /**
   * Check a pending command expansion.
   * @param token - Complete token before Space.
   * @returns Whether Space should leave it as text.
   */
  matchesToken(token: string): boolean {
    return token === this.token
  }

  /**
   * Check the submitted prompt without matching its arguments.
   * @param line - Submitted draft including arguments.
   * @returns Whether Enter should leave the draft as text.
   */
  matchesLine(line: string): boolean {
    return this.token !== undefined && leadingToken(line) === this.token
  }
}
