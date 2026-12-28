/**
 * Styles of the posters, in the order they must load: the Agents look first, then what the other pages add or change.
 * Import this and not `poster.css` alone: with two separate imports the order would depend on which page opens first.
 */
import '@/screens/agents/agents.css'
import './poster.css'
