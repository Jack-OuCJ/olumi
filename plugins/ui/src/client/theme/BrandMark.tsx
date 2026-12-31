/** The standalone hero's olumi mark shares the Desktop symbol. */
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import symbol from '../assets/olumi.svg'

/**
 * @param props - Square edge provided by the hero's layout.
 * @returns A decorative brand mark beside the existing headline.
 */
export function BrandMark({ size }: PropsRuntime<'conversation.hero.brand.mark'>) {
  return <img src={symbol} width={size} height={size} alt="" draggable={false} />
}
