/**
 * Colours and symbols of agents: the closed lists of ids, the shade each colour is drawn with, the icon each
 * symbol is drawn with and the stable default of an agent that never chose.
 *
 * Role: the agent card stores only short ids (`AGENT_COLORS` / `AGENT_SYMBOLS` in `data/profiles.ts`, checked by
 * the shell); everything visual lives here so a shade can be tuned without touching stored data. The shades
 * are chosen so white text on them reaches at least 4.5:1 contrast.
 * Used by: `AgentsPage`, `AgentEditorDialog`, the editor steps, `agent-examples.ts`; the automation and project posters
 * use the same colours (`colorOf`, `colorFor`, `colorStyle`).
 */
// Helpers and constants live beside the `SymbolIcon` component on purpose: they share the same id tables.
/* eslint-disable react-refresh/only-export-components */
import {
  BookOpen,
  Bot,
  Briefcase,
  Calculator,
  Calendar,
  Camera,
  ChartColumn,
  Code,
  FileText,
  GraduationCap,
  HeartPulse,
  House,
  Languages,
  Leaf,
  Lightbulb,
  Mail,
  Megaphone,
  Music,
  PenLine,
  Plane,
  Scale,
  ShoppingCart,
  Sparkles,
  Users,
  Wrench,
  type LucideIcon,
} from 'lucide-react'

import { AGENT_COLORS, AGENT_SYMBOLS, type AgentColor, type AgentSymbol } from '@/data/profiles'

/** HSL channels (`h s% l%`) of each colour, used as the `--f` custom property of a poster. */
export const COLOR_HSL: Record<AgentColor, string> = {
  red: '0 68% 40%',
  orange: '20 78% 36%',
  ochre: '40 82% 27%',
  green: '152 62% 24%',
  teal: '189 78% 24%',
  blue: '217 66% 42%',
  violet: '258 46% 50%',
  plum: '322 54% 36%',
  graphite: '240 5% 34%',
}

/** Icon of each symbol. */
export const SYMBOL_ICON: Record<AgentSymbol, LucideIcon> = {
  sparkles: Sparkles,
  bot: Bot,
  calculator: Calculator,
  mail: Mail,
  languages: Languages,
  'graduation-cap': GraduationCap,
  users: Users,
  'file-text': FileText,
  lightbulb: Lightbulb,
  'chart-column': ChartColumn,
  calendar: Calendar,
  scale: Scale,
  'pen-line': PenLine,
  'book-open': BookOpen,
  briefcase: Briefcase,
  house: House,
  'heart-pulse': HeartPulse,
  'shopping-cart': ShoppingCart,
  megaphone: Megaphone,
  plane: Plane,
  leaf: Leaf,
  camera: Camera,
  music: Music,
  wrench: Wrench,
  code: Code,
}

/** Symbols the editor offers, in order: all but `sparkles`, which belongs to the built-in agent. */
export const PICKABLE_SYMBOLS: readonly AgentSymbol[] = AGENT_SYMBOLS.filter((s) => s !== 'sparkles')

/** Look given to a new agent until the user changes it. */
export const NEW_AGENT_LOOK: { color: AgentColor; symbol: AgentSymbol } = { color: 'graphite', symbol: 'bot' }

/** Type guards: a stored value this version does not know is treated as "never chosen". */
export const isAgentColor = (v: unknown): v is AgentColor => typeof v === 'string' && (AGENT_COLORS as readonly string[]).includes(v)
export const isAgentSymbol = (v: unknown): v is AgentSymbol => typeof v === 'string' && (AGENT_SYMBOLS as readonly string[]).includes(v)

/** Small stable hash of `text` (same text, same number), to give agents that never chose different colours. */
function hash(text: string): number {
  let h = 0
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return h
}

/**
 * Colour and symbol to draw for an agent. The built-in agent is red with sparkles; an old agent that never
 * chose gets a colour derived from its slug (so it keeps the same one on every visit) and the robot.
 * Stored values win when they are valid.
 */
export function lookOf(agent: { slug: string; builtin: boolean; color?: string; symbol?: string }): { color: AgentColor; symbol: AgentSymbol } {
  const fallbackColor: AgentColor = agent.builtin ? 'red' : AGENT_COLORS[hash(agent.slug) % AGENT_COLORS.length]
  const fallbackSymbol: AgentSymbol = agent.builtin ? 'sparkles' : 'bot'
  return {
    color: isAgentColor(agent.color) ? agent.color : fallbackColor,
    symbol: isAgentSymbol(agent.symbol) ? agent.symbol : fallbackSymbol,
  }
}

/** Colours given automatically: all but the grey, which looks switched off beside the others. */
const AUTO_COLORS = AGENT_COLORS.filter((c) => c !== 'graphite')
/** Start value of the mix below: this one gives the first-run examples of each page four different colours, in both languages. */
const COLOR_SEED = 178

/**
 * Colour of an element whose user never picked one (automations by name, projects by slug): derived from `key`, so the same
 * element keeps the same one everywhere and at every start. The multiplications spread similar names over the colours.
 */
export function colorFor(key: string): AgentColor {
  let v = hash(key.trim().toLowerCase()) ^ COLOR_SEED
  v = Math.imul(v ^ (v >>> 16), 0x45d9f3b)
  v = Math.imul(v ^ (v >>> 13), 0x45d9f3b)
  return AUTO_COLORS[((v ^ (v >>> 16)) >>> 0) % AUTO_COLORS.length]!
}

/** Colour of a project or an automation: the one the user picked, else the one derived from `key` (slug or name). */
export const colorOf = (stored: string | null | undefined, key: string): AgentColor => (isAgentColor(stored) ? stored : colorFor(key))

/** Inline style that sets the poster colour (`--f`) for the CSS of `desktop.agents.css`. */
export const colorStyle = (color: AgentColor) => ({ '--f': COLOR_HSL[color] }) as React.CSSProperties

/** Draws the icon of `symbol`; decorative, so hidden from assistive technology. */
export function SymbolIcon({ symbol, className }: { symbol: AgentSymbol; className?: string }) {
  const Icon = SYMBOL_ICON[symbol]
  return <Icon aria-hidden className={className} />
}
