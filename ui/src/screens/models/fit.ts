/** Colour of the "how well does it run here" verdict; used by the two lists of the Discover tab. */
import type { Fit } from '../../backend/models/api'
import type { Tone } from './ui'

/** "Not suitable" is a fact about the computer, not an error: it stays grey. */
export const FIT_TONE: Record<Fit, Tone> = { good: 'good', slow: 'warn', not_suitable: 'neutral' }
