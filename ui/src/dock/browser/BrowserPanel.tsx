/**
 * BrowserPanel — the agent screen: the agent browser streamed inside the right dock.
 *
 * Phase 2 of docs/piano-browser-integrato.md ("Schermo dell'agente"). The shell runs the installed
 * Chrome/Edge off screen with the agent profile and streams its tab here
 * (src-tauri/src/browser/screen.rs):
 * - frames: pulled one at a time with `browser_frame` (raw bytes parsed by `frames.ts`): the next
 *   one is asked only once the previous is drawn, so a slow WebView skips frames instead of
 *   queueing them and a failed request is just asked again (frames used to be pushed through a
 *   Tauri `Channel`, where one lost message froze the screen for good: see screen.rs docs). The canvas keeps the frame's aspect ratio (`object-contain`)
 *   and clicks are mapped through the letterbox, so a frame that predates a resize is never
 *   stretched;
 * - viewport: the page viewport is set to the CSS size of the canvas area and follows its resizes,
 *   so mouse coordinates map 1:1 and the page lays out for the panel;
 * - input: mouse, wheel and keyboard are forwarded with `browser_input` (whitelisted on the Rust
 *   side); clipboard shortcuts use Chrome's editing commands, so copy/paste use the OS clipboard;
 * - toolbar: back/forward/reload, address bar (URL, host or search), "open in a window" for what
 *   the stream cannot do yet (Google sign-in, file pickers, native popups);
 * - JavaScript dialogs (`alert`, `confirm`, `prompt`, "leave this page?") block the page: they are
 *   shown as a card over the screen and answered with `browser_dialog`;
 * - while the agent uses the browser (its tools, through the shell bridge) a banner under the
 *   toolbar says what it is doing (`agent-activity.ts`), the screen gets a coloured frame for the
 *   whole turn, and the element it is about to click, type into or choose from is outlined
 *   (`control.ts`, `useAgentHighlight`);
 * - control (plan 1.8 / 2.4, `control.ts`): "Prendo io il controllo" makes the agent's browser
 *   tools wait until "Restituisci ad AION"; when the agent hands over (the `handoff` browser tool: sign in,
 *   CAPTCHA, ...) the banner shows what it asks, with "Ho finito" and "Annulla"; for a sign-in or a
 *   CAPTCHA the shell notices by itself when it is done. While the user drives the frame turns to
 *   the warning colour. The user's input is never blocked: the screen works in every mode;
 * - only a panel that is actually on screen streams: the shell renders the dock twice (desktop
 *   column and mobile sheet, one hidden by CSS), and the shell keeps a single stream, so a hidden
 *   copy that started would take the stream away from the visible one and freeze it;
 * - a crashed page shows a reload card instead of a frozen frame. Popups and `target=_blank` tabs
 *   are followed by the shell (the screen switches to them and back), nothing to do here.
 *
 * Not covered yet (plan 2.6-2.8): IME composition, native `<select>` popups, file choosers,
 * cursor shape.
 *
 * Rendered by `dock/DockShell.tsx` for the `browser` tab (lazy-loaded).
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, Hand, Loader2, RotateCw, X } from 'lucide-react'
import { Channel, invoke } from '@tauri-apps/api/core'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { useAnyConversationStreaming } from '@/lib/stream-activity'
import { activityLabelKey, useAgentBrowserActivity } from './agent-activity'
import { BrowserDownloads } from './BrowserDownloads'
import { releaseControl, takeControl, useAgentHighlight, useBrowserControl, useBrowserEnabled } from './control'
import { hasArea, mapPoint, pageRectToElement, parseFrame, toBytes, type Frame } from './frames'

/** Viewport sent to the shell: CSS pixels of the canvas area plus the device pixel ratio. */
interface Viewport {
  width: number
  height: number
  scale: number
}

/** Reply of `browser_screen_start` (`ScreenInfo` in commands.rs). */
interface ScreenInfo {
  browser: string
  product: string
  generation: number
  url: string
  title: string
}

/** JSON events of the stream (`ScreenEvent` in screen.rs). */
type ScreenEvent =
  | { type: 'page'; url: string; title: string }
  | { type: 'loading'; loading: boolean }
  | { type: 'closed' }
  | { type: 'dialog'; dialogType: string; message: string; defaultPrompt: string }
  | { type: 'dialogClosed' }
  | { type: 'crashed' }

/** A JavaScript dialog waiting for the user's answer. */
interface PendingDialog {
  /** `alert`, `confirm`, `prompt` or `beforeunload`. */
  dialogType: string
  message: string
  defaultPrompt: string
}

type Phase = 'starting' | 'live' | 'error' | 'closed'

/** Wheel deltas in lines/pages are converted to pixels, which is what CDP expects. */
const LINE_HEIGHT_PX = 40

/** Resizes are applied after the panel has been still for this long (dragging the dock edge). */
const RESIZE_DEBOUNCE_MS = 150
/** Pause before asking again for a frame after a failed `browser_frame` request. */
const FRAME_RETRY_MS = 200

/** CDP modifier bitmask: Alt=1, Ctrl=2, Meta=4, Shift=8. */
function modifiersOf(e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
}

/** DOM `MouseEvent.button` → CDP button name. */
const BUTTON_NAMES = ['left', 'middle', 'right', 'back', 'forward'] as const

/** Button name for a move while buttons are held (drag), from the DOM `buttons` bitmask. */
function heldButton(buttons: number): string {
  if (buttons & 1) return 'left'
  if (buttons & 2) return 'right'
  if (buttons & 4) return 'middle'
  return 'none'
}

/** Ctrl/Cmd shortcuts mapped to Chrome editing commands (work through CDP on every OS). */
const EDIT_SHORTCUTS: Record<string, string> = {
  a: 'selectAll',
  c: 'copy',
  x: 'cut',
  v: 'paste',
  z: 'undo',
  y: 'redo',
}

/** Sizes needed to place outlines on the screen: frame bitmap and the page CSS size it shows. */
interface FrameGeometry {
  bitmap: { width: number; height: number }
  page: { width: number; height: number }
}

/** i18n key of the label shown next to an outlined element, by bridge method. */
const HIGHLIGHT_LABELS: Record<string, string> = {
  click: 'browser.highlight_click',
  type: 'browser.highlight_type',
  select: 'browser.highlight_select',
}

/** Fire-and-forget input: a dropped event is harmless and must never surface as an error. */
function sendInput(event: Record<string, unknown>) {
  void invoke('browser_input', { event }).catch(() => {})
}

/** The agent screen panel. */
export function BrowserPanel() {
  const t = useT()
  const hostRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewportRef = useRef<Viewport | null>(null)
  /** CSS size of the page area shown by the frame on the canvas (for click mapping). */
  const frameCssRef = useRef<{ width: number; height: number } | null>(null)
  const addressFocused = useRef(false)

  const [phase, setPhase] = useState<Phase>('starting')
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<ScreenInfo | null>(null)
  const [address, setAddress] = useState('')
  const [title, setTitle] = useState('')
  const [loading, setLoading] = useState(false)
  const [inWindow, setInWindow] = useState(false)
  const [dialog, setDialog] = useState<PendingDialog | null>(null)
  const [promptText, setPromptText] = useState('')
  const [crashed, setCrashed] = useState(false)
  /** The agent used the browser during the running turn (keeps the frame on between tool calls). */
  const [engaged, setEngaged] = useState(false)
  const agent = useAgentBrowserActivity(() => setEngaged(true))
  const turnRunning = useAnyConversationStreaming()
  // A finished turn ends the agent's drive (state adjusted during render, React's documented pattern).
  if (engaged && !turnRunning) setEngaged(false)
  const control = useBrowserControl()
  // Turned off by the company's IT: the start fails anyway; say why instead of a raw error.
  const enabled = useBrowserEnabled()
  const highlight = useAgentHighlight()
  /** Screen element size and frame geometry, for outlines (state: they drive rendering). */
  const [screenSize, setScreenSize] = useState({ width: 0, height: 0 })
  const [geometry, setGeometry] = useState<FrameGeometry | null>(null)
  const geometryRef = useRef<FrameGeometry | null>(null)
  /** Bumped by "retry"/"restart" to run the start effect again. */
  const [startKey, setStartKey] = useState(0)
  /** The screen area is laid out with a size (false inside a `display: none` copy of the dock). */
  const [shown, setShown] = useState(false)

  /** Current viewport of the canvas area, or null while it has no size yet. */
  const measure = useCallback((): Viewport | null => {
    const host = hostRef.current
    if (!host) return null
    const rect = host.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return null
    return { width: Math.floor(rect.width), height: Math.floor(rect.height), scale: window.devicePixelRatio || 1 }
  }, [])

  // Track whether this copy of the panel is on screen (see module docs: one stream at a time).
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const update = () => {
      const rect = host.getBoundingClientRect()
      setShown(hasArea(rect))
      setScreenSize((prev) => (prev.width === rect.width && prev.height === rect.height ? prev : { width: rect.width, height: rect.height }))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // Start the stream once the panel is on screen (and on retry); stop exactly this stream when it
  // unmounts or is hidden.
  useEffect(() => {
    if (!shown) return
    let disposed = false
    const viewport = measure() ?? { width: 800, height: 600, scale: window.devicePixelRatio || 1 }
    viewportRef.current = viewport

    /** Decodes and draws one frame; a corrupt frame is skipped (the next repaints everything). */
    const draw = async (frame: Frame) => {
      try {
        const bitmap = await createImageBitmap(new Blob([frame.jpeg], { type: 'image/jpeg' }))
        const canvas = canvasRef.current
        if (canvas && !disposed) {
          if (frame.cssWidth > 0 && frame.cssHeight > 0) {
            frameCssRef.current = { width: frame.cssWidth, height: frame.cssHeight }
          }
          if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
            canvas.width = bitmap.width
            canvas.height = bitmap.height
          }
          canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
          // Keep the outline geometry in step with the frame (state only when it changes).
          const page = frameCssRef.current ?? viewportRef.current
          const prev = geometryRef.current
          if (
            page &&
            (!prev || prev.bitmap.width !== bitmap.width || prev.bitmap.height !== bitmap.height || prev.page.width !== page.width || prev.page.height !== page.height)
          ) {
            geometryRef.current = { bitmap: { width: bitmap.width, height: bitmap.height }, page: { width: page.width, height: page.height } }
            setGeometry(geometryRef.current)
          }
        }
        bitmap.close()
      } catch {
        // Skipped: see above.
      }
    }

    /**
     * Frame loop of stream `generation`: ask for a frame newer than the last drawn one, draw it,
     * repeat. Ends when the panel unmounts or the shell reports the stream stopped.
     */
    const pullFrames = async (generation: number) => {
      let after = 0
      while (!disposed) {
        let data: unknown
        try {
          data = await invoke('browser_frame', { generation, after })
        } catch (e) {
          if (String(e).includes('stopped')) return
          // Transient IPC failure: wait a moment and ask again for the same frame.
          await new Promise((resolve) => setTimeout(resolve, FRAME_RETRY_MS))
          continue
        }
        const bytes = toBytes(data)
        const frame = bytes ? parseFrame(bytes) : null
        if (!frame || disposed) continue
        after = frame.seq
        await draw(frame)
      }
    }

    const events = new Channel<ScreenEvent>()
    events.onmessage = (event) => {
      if (disposed) return
      if (event.type === 'page') {
        setTitle(event.title)
        if (!addressFocused.current) setAddress(event.url)
      } else if (event.type === 'loading') {
        setLoading(event.loading)
      } else if (event.type === 'closed') {
        setPhase('closed')
      } else if (event.type === 'dialog') {
        setDialog({ dialogType: event.dialogType, message: event.message, defaultPrompt: event.defaultPrompt })
        setPromptText(event.defaultPrompt)
      } else if (event.type === 'dialogClosed') {
        setDialog(null)
      } else if (event.type === 'crashed') {
        setCrashed(true)
      }
    }

    const started = invoke<ScreenInfo>('browser_screen_start', { viewport, events })
    started.then(
      (screen) => {
        if (disposed) return
        void pullFrames(screen.generation)
        setInfo(screen)
        setTitle(screen.title)
        if (!addressFocused.current) setAddress(screen.url)
        setError(null)
        setPhase('live')
      },
      (e: unknown) => {
        if (disposed) return
        setError(String(e))
        setPhase('error')
      },
    )

    return () => {
      disposed = true
      // Stop only our own generation: a newer panel may already be streaming.
      void started.then((screen) => invoke('browser_screen_stop', { generation: screen.generation })).catch(() => {})
    }
  }, [measure, startKey, shown])

  // Follow the panel size (dock resize, window resize), debounced.
  useEffect(() => {
    const host = hostRef.current
    if (!host || phase !== 'live') return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const next = measure()
        const prev = viewportRef.current
        if (!next || (prev && prev.width === next.width && prev.height === next.height && prev.scale === next.scale)) return
        viewportRef.current = next
        void invoke('browser_screen_resize', { viewport: next }).catch(() => {})
      }, RESIZE_DEBOUNCE_MS)
    })
    observer.observe(host)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [measure, phase])

  /**
   * Page coordinates (CSS pixels) of a pointer event. The frame is drawn letterboxed inside the
   * canvas element (`object-contain`), so the offset and scale of the drawn image are computed from
   * the frame's own size, then mapped to the CSS size the frame shows.
   */
  const pointFrom = (e: { clientX: number; clientY: number }) => {
    const canvas = canvasRef.current
    const page = frameCssRef.current ?? viewportRef.current
    if (!canvas || !page) return { x: 0, y: 0 }
    return mapPoint({ x: e.clientX, y: e.clientY }, canvas.getBoundingClientRect(), canvas, page)
  }

  // Mouse moves are coalesced to one per animation frame: enough for hover and drag, and it keeps
  // the input queue short.
  const moveRef = useRef<{ x: number; y: number; buttons: number; modifiers: number } | null>(null)
  const moveScheduled = useRef(false)
  const onMouseMove = (e: React.MouseEvent) => {
    moveRef.current = { ...pointFrom(e), buttons: e.buttons, modifiers: modifiersOf(e) }
    if (moveScheduled.current) return
    moveScheduled.current = true
    requestAnimationFrame(() => {
      moveScheduled.current = false
      const move = moveRef.current
      if (!move) return
      sendInput({ kind: 'mouse', type: 'mouseMoved', ...move, button: heldButton(move.buttons) })
    })
  }

  const onMouseButton = (e: React.MouseEvent, type: 'mousePressed' | 'mouseReleased') => {
    e.preventDefault()
    if (type === 'mousePressed') canvasRef.current?.focus()
    sendInput({
      kind: 'mouse',
      type,
      ...pointFrom(e),
      button: BUTTON_NAMES[e.button] ?? 'none',
      buttons: e.buttons,
      clickCount: Math.max(1, e.detail),
      modifiers: modifiersOf(e),
    })
  }

  // Wheel needs a non-passive native listener to stop the dock from scrolling.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const unit = e.deltaMode === 1 ? LINE_HEIGHT_PX : e.deltaMode === 2 ? (viewportRef.current?.height ?? 600) : 1
      sendInput({
        kind: 'mouse',
        type: 'mouseWheel',
        ...pointFrom(e),
        deltaX: e.deltaX * unit,
        deltaY: e.deltaY * unit,
        modifiers: modifiersOf(e),
      })
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [])

  const onKey = (e: React.KeyboardEvent, down: boolean) => {
    // Composition (IME) is not supported yet: let it pass instead of sending half-composed keys.
    if (e.nativeEvent.isComposing) return
    // Every key goes to the page, never to AION (Ctrl+R must not reload the app, Tab must not
    // move focus out of the screen).
    e.preventDefault()
    const shortcut = (e.ctrlKey || e.metaKey) && !e.altKey
    if (!down) {
      sendInput({ kind: 'key', type: 'keyUp', key: e.key, code: e.code, keyCode: e.keyCode, modifiers: modifiersOf(e) })
      return
    }
    // AltGr arrives as Ctrl+Alt on Windows and still produces text (e.g. "@" on Italian layouts).
    const text = e.key === 'Enter' ? '\r' : e.key.length === 1 && !shortcut ? e.key : undefined
    const command = shortcut ? EDIT_SHORTCUTS[e.key.toLowerCase()] : undefined
    const commands = command ? [e.key.toLowerCase() === 'z' && e.shiftKey ? 'redo' : command] : []
    sendInput({
      kind: 'key',
      type: text ? 'keyDown' : 'rawKeyDown',
      key: e.key,
      code: e.code,
      text,
      keyCode: e.keyCode,
      // AltGr text must not look like a Ctrl+Alt shortcut to the page.
      modifiers: text && e.ctrlKey && e.altKey ? 0 : modifiersOf(e),
      commands,
    })
  }

  const navigate = (e: FormEvent) => {
    e.preventDefault()
    const value = address.trim()
    if (!value) return
    ;(document.activeElement as HTMLElement | null)?.blur()
    canvasRef.current?.focus()
    void invoke('browser_navigate', { address: value }).then(
      () => setError(null),
      (err: unknown) => setError(String(err)),
    )
  }

  const history = (action: 'back' | 'forward' | 'reload') => {
    if (action === 'reload') setCrashed(false)
    void invoke('browser_history', { action }).catch(() => {})
  }

  /** Answers the pending JavaScript dialog; the card closes on the shell's `dialogClosed`. */
  const answerDialog = (accept: boolean) => {
    const pending = dialog
    if (!pending) return
    setDialog(null)
    void invoke('browser_dialog', {
      accept,
      promptText: pending.dialogType === 'prompt' && accept ? promptText : null,
    }).catch((err: unknown) => setError(String(err)))
    canvasRef.current?.focus()
  }

  /**
   * "Apri nella finestra" and back. The agent browser runs headless (no window), so the shell
   * relaunches it with a real window on the same page, and headless again on the way back; that is
   * a new browser, so coming back starts a new stream (`restart`).
   */
  const toggleWindow = () => {
    const visible = !inWindow
    void invoke('browser_window', { visible }).then(
      () => (visible ? setInWindow(true) : restart()),
      (err: unknown) => setError(String(err)),
    )
  }

  function restart() {
    setPhase('starting')
    setError(null)
    setInWindow(false)
    setDialog(null)
    setCrashed(false)
    setStartKey((k) => k + 1)
  }

  const live = phase === 'live'
  const userDrives = control.mode !== 'agent'
  const agentDrives = !userDrives && (agent !== null || (engaged && turnRunning))
  const outline = highlight && geometry ? pageRectToElement(highlight, screenSize, geometry.bitmap, geometry.page) : null
  const bannerButton = 'shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors'
  const toolButton =
    'flex shrink-0 items-center justify-center rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground disabled:opacity-40 disabled:hover:bg-transparent'

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="browser-panel">
      {/* Toolbar: history, address bar, open in a window */}
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-2 py-1.5">
        <button type="button" className={toolButton} disabled={!live} onClick={() => history('back')} title={t('browser.back')} aria-label={t('browser.back')}>
          <ArrowLeft size={14} />
        </button>
        <button type="button" className={toolButton} disabled={!live} onClick={() => history('forward')} title={t('browser.forward')} aria-label={t('browser.forward')}>
          <ArrowRight size={14} />
        </button>
        <button type="button" className={toolButton} disabled={!live} onClick={() => history('reload')} title={t('browser.reload')} aria-label={t('browser.reload')}>
          {loading ? <Loader2 size={14} className="animate-spin" /> : <RotateCw size={14} />}
        </button>
        <form onSubmit={navigate} className="min-w-0 flex-1">
          <input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onFocus={(e) => {
              addressFocused.current = true
              e.target.select()
            }}
            onBlur={() => {
              addressFocused.current = false
            }}
            disabled={!live}
            placeholder={t('browser.address_placeholder')}
            title={title}
            spellCheck={false}
            className="w-full rounded-md border border-border/60 bg-background/60 px-2 py-1 text-xs text-foreground outline-none focus:border-primary/50 focus:ring-2 focus:ring-primary/15"
          />
        </form>
        <button
          type="button"
          className={cn(toolButton, inWindow && 'bg-primary/10 text-primary')}
          disabled={!live}
          onClick={toggleWindow}
          title={inWindow ? t('browser.back_to_panel') : t('browser.open_window')}
          aria-label={inWindow ? t('browser.back_to_panel') : t('browser.open_window')}
        >
          <ExternalLink size={14} />
        </button>
      </div>

      {control.mode === 'handoff' ? (
        // The agent waits for the user: what it asks, and how control comes back.
        <div className="flex shrink-0 items-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-foreground" role="status">
          <Hand size={13} className="shrink-0 text-warning" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium" title={control.reason}>
              {t('browser.handoff_title', { reason: control.reason })}
            </p>
            <p className="truncate text-muted-foreground">
              {t(control.kind === 'other' ? 'browser.handoff_hint_manual' : 'browser.handoff_hint_auto')}
            </p>
          </div>
          <button type="button" onClick={() => void releaseControl(true).catch(() => {})} className={cn(bannerButton, 'text-muted-foreground hover:bg-muted/60')}>
            {t('browser.handoff_cancel')}
          </button>
          <button type="button" onClick={() => void releaseControl().catch(() => {})} className={cn(bannerButton, 'bg-warning text-white hover:bg-warning/90')}>
            {t('browser.handoff_done')}
          </button>
        </div>
      ) : control.mode === 'user' ? (
        <div className="flex shrink-0 items-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-foreground" role="status">
          <Hand size={13} className="shrink-0 text-warning" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{t('browser.user_in_control')}</span>
          <button type="button" onClick={() => void releaseControl().catch(() => {})} className={cn(bannerButton, 'bg-warning text-white hover:bg-warning/90')}>
            {t('browser.give_back')}
          </button>
        </div>
      ) : agentDrives ? (
        // The agent is using this tab: say what it does, so the user knows the screen moves by itself.
        <div className="flex shrink-0 items-center gap-2 border-b border-primary/20 bg-primary/10 px-3 py-1 text-xs text-primary" role="status">
          <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {agent ? t(activityLabelKey(agent.action), { detail: agent.detail }) : t('browser.agent_driving')}
          </span>
          <button type="button" onClick={() => void takeControl().catch(() => {})} className={cn(bannerButton, 'text-primary hover:bg-primary/15')}>
            {t('browser.take_control')}
          </button>
        </div>
      ) : null}
      {/* Screen */}
      <div ref={hostRef} className="relative min-h-0 flex-1 overflow-hidden bg-white">
        <canvas
          ref={canvasRef}
          tabIndex={0}
          className="block h-full w-full object-contain outline-none"
          onMouseDown={(e) => onMouseButton(e, 'mousePressed')}
          onMouseUp={(e) => onMouseButton(e, 'mouseReleased')}
          onMouseMove={onMouseMove}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => onKey(e, true)}
          onKeyUp={(e) => onKey(e, false)}
          aria-label={t('browser.screen_label')}
          title={info ? `${info.browser} · ${info.product}` : undefined}
        />
        {live && !inWindow && (agentDrives || userDrives) ? (
          // Frame around the screen: who drives (primary: the agent; warning: the user).
          <div
            aria-hidden
            className={cn(
              'pointer-events-none absolute inset-0 border-2',
              userDrives ? 'border-warning shadow-[inset_0_0_14px_hsl(var(--warning)/0.35)]' : 'border-primary shadow-[inset_0_0_14px_hsl(var(--primary)/0.35)]',
            )}
          />
        ) : null}
        {live && !inWindow && highlight && outline ? (
          // Outline of the element the agent is about to act on, with what it does.
          <div
            aria-hidden
            className="pointer-events-none absolute border-2 border-primary bg-primary/10 shadow-[0_0_0_4px_hsl(var(--primary)/0.2)] transition-all duration-150"
            style={{ left: outline.left, top: outline.top, width: Math.max(outline.width, 8), height: Math.max(outline.height, 8) }}
          >
            <span
              className={cn(
                'absolute left-0 max-w-64 truncate bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground',
                // Above the element, or below it when there is no room at the top of the screen.
                outline.top < 22 ? 'top-full mt-1' : 'bottom-full mb-1',
              )}
            >
              {t(HIGHLIGHT_LABELS[highlight.action] ?? 'browser.highlight_click', { label: highlight.label })}
            </span>
          </div>
        ) : null}
        {phase !== 'live' || inWindow ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-card/95 p-6 text-center text-xs text-muted-foreground">
            {phase === 'starting' ? (
              <>
                <Loader2 size={18} className="animate-spin" />
                <p>{t('browser.starting')}</p>
              </>
            ) : null}
            {phase === 'error' || phase === 'closed' ? (
              <>
                {phase === 'error' ? <X size={18} className="text-destructive" /> : null}
                <p className={phase === 'error' ? 'text-destructive' : undefined}>
                  {phase === 'error' ? (enabled ? t('browser.error', { error: error ?? '' }) : t('browser.disabled_by_policy')) : t('browser.closed')}
                </p>
                <button type="button" onClick={restart} hidden={!enabled} className="rounded-md bg-primary/10 px-3 py-1.5 font-medium text-primary hover:bg-primary/15">
                  {t('browser.restart')}
                </button>
              </>
            ) : null}
            {phase === 'live' && inWindow ? (
              <>
                <p>{t('browser.in_window')}</p>
                <button type="button" onClick={toggleWindow} className="rounded-md bg-primary/10 px-3 py-1.5 font-medium text-primary hover:bg-primary/15">
                  {t('browser.back_to_panel')}
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {live && !inWindow && dialog ? (
          // Modal over the screen: the page is blocked until the dialog is answered anyway.
          <div className="absolute inset-0 flex items-center justify-center bg-black/30 p-4" role="dialog" aria-modal="true">
            <form
              className="w-full max-w-sm rounded-lg border border-border bg-card p-4 text-sm shadow-lg"
              onSubmit={(e) => {
                e.preventDefault()
                answerDialog(true)
              }}
            >
              <p className="mb-1 text-xs font-medium text-muted-foreground">{t('browser.dialog_title')}</p>
              <p className="mb-3 whitespace-pre-wrap break-words text-foreground">
                {dialog.dialogType === 'beforeunload' ? t('browser.dialog_leave') : dialog.message}
              </p>
              {dialog.dialogType === 'prompt' ? (
                <input
                  autoFocus
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  className="mb-3 w-full rounded-md border border-border/60 bg-background px-2 py-1 text-xs outline-none focus:border-primary/50"
                />
              ) : null}
              <div className="flex justify-end gap-2">
                {dialog.dialogType !== 'alert' ? (
                  <button type="button" onClick={() => answerDialog(false)} className="rounded-md px-3 py-1.5 text-xs text-muted-foreground hover:bg-muted/60">
                    {dialog.dialogType === 'beforeunload' ? t('browser.dialog_stay') : t('browser.dialog_cancel')}
                  </button>
                ) : null}
                <button type="submit" autoFocus={dialog.dialogType !== 'prompt'} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90">
                  {dialog.dialogType === 'beforeunload' ? t('browser.dialog_leave_button') : t('browser.dialog_ok')}
                </button>
              </div>
            </form>
          </div>
        ) : null}
        {live && !inWindow && crashed ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-card/95 p-6 text-center text-xs text-muted-foreground">
            <X size={18} className="text-destructive" />
            <p>{t('browser.crashed')}</p>
            <button type="button" onClick={() => history('reload')} className="rounded-md bg-primary/10 px-3 py-1.5 font-medium text-primary hover:bg-primary/15">
              {t('browser.reload')}
            </button>
          </div>
        ) : null}
      </div>
      <BrowserDownloads />
      {phase === 'live' && error ? (
        <p className="shrink-0 truncate border-t border-border/60 px-2 py-1 text-[11px] text-destructive" title={error}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
