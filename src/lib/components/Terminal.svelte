<script lang="ts">
  // The terminal window: prompt, keys, output, themes and window controls
  // over the shell in ../shell. The page is prerendered with the static frame
  // and the <noscript> fallback; the controls that only work with JS (window
  // buttons, resize handles) render once the component has mounted.
  //
  // The native input owns the line being edited, so its text, caret and width
  // are read and written on the element itself. Everything shown around it is
  // component state.
  import { onMount, tick } from "svelte";
  import { createAnsiRenderer } from "../ansi";
  import { loadRepos } from "../github";
  import { ABOUT, PROJECTS, SITE, projectUrl } from "../profile";
  import { COMMANDS } from "../shell/commands";
  import { buildFsImage, DEFAULT_ALIASES, DEFAULT_ENV } from "../shell/fs-image";
  import { createShell } from "../shell/shell";
  import type { Host } from "../shell/types";
  import { createVfs } from "../shell/vfs";
  import { escapeHtml as esc, shouldInterceptTab } from "../terminal";
  import { clampRect, resizeRect, type Rect, type ResizeEdge } from "../window";

  const reposDisplay = SITE.reposUrl.replace(/^https?:\/\//, "");

  /** Oldest lines fall off the top, as in any terminal with finite scrollback. */
  const SCROLLBACK_LINES = 2000;
  // The first entry is the stylesheet default; the others are data-theme overrides.
  const THEMES = ["mocha", "macchiato", "frappe", "latte", "night"];
  const THEME_KEY = "clssck:theme";
  const EDGES: ResizeEdge[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

  let term: HTMLElement;
  let bar: HTMLElement;
  let view: HTMLElement;
  let out: HTMLElement;
  let kbd: HTMLInputElement;
  let cell: HTMLElement;
  let dock: HTMLButtonElement;

  let ready = $state(false);
  let theme = $state(THEMES[0]!);

  // ---- output ---------------------------------------------------------------

  interface Line {
    id: number;
    /** Escaped markup from the ANSI renderer or the prompt echo. */
    html: string;
    err: boolean;
  }
  let lines = $state.raw<Line[]>([]);
  let nextLineId = 0;

  function appendLines(html: string[], err = false) {
    if (!html.length) return;
    const added = html.map((h) => ({ id: nextLineId++, html: h, err }));
    lines = [...lines, ...added].slice(-SCROLLBACK_LINES);
  }

  /** Pin the screen to its last line once pending output has rendered. */
  let scrollQueued = false;
  function scrollDown() {
    if (scrollQueued) return;
    scrollQueued = true;
    void tick().then(() => {
      scrollQueued = false;
      view.scrollTop = view.scrollHeight;
    });
  }

  // stdout and stderr each keep their own unfinished line and open styles.
  const streams = {
    out: { partial: "", ansi: createAnsiRenderer() },
    err: { partial: "", ansi: createAnsiRenderer() },
  };

  function storedTheme(): string | null {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      return saved && THEMES.includes(saved) ? saved : null;
    } catch {
      return null; // storage disabled: the default theme applies
    }
  }

  const host: Host = {
    write(text, stream) {
      const s = streams[stream];
      const parts = (s.partial + text).split("\n");
      s.partial = parts.pop()!;
      // A burst longer than the scrollback would be trimmed away anyway.
      appendLines(
        parts.slice(-SCROLLBACK_LINES).map((l) => s.ansi.render(l)),
        stream === "err"
      );
      scrollDown();
    },
    clear() {
      lines = [];
    },
    exit() {
      // typed, so it follows the keyboard path: no animation
      void hideWindow("closed", true);
    },
    open(url) {
      window.open(url, "_blank", "noopener");
    },
    cols() {
      // `cell` holds twenty monospace characters
      const width = cell.getBoundingClientRect().width / 20;
      return width > 0 ? Math.max(20, Math.floor(out.clientWidth / width)) : 80;
    },
    now: () => new Date(),
    random: Math.random,
    loadRepos: () => loadRepos(),
    themes: () => THEMES,
    theme: () => theme,
    setTheme(name) {
      if (!THEMES.includes(name)) return false;
      theme = name;
      try {
        localStorage.setItem(THEME_KEY, name);
      } catch {
        // storage disabled: the theme still applies for this visit
      }
      return true;
    },
  };

  // ---- session --------------------------------------------------------------

  // The filesystem is the machine: it outlives a closed window. Each window
  // gets its own shell (cwd, variables, aliases, history) on top of it.
  const fs = createVfs(
    buildFsImage(COMMANDS, { startedAt: Date.now(), now: Date.now }),
    { user: DEFAULT_ENV.USER! }
  );
  const newShell = () =>
    createShell({
      fs,
      host,
      commands: COMMANDS,
      env: { ...DEFAULT_ENV },
      aliases: { ...DEFAULT_ALIASES },
      name: "zsh",
    });
  let shell = newShell();

  /** The working directory as the prompt and the title bar show it. */
  let path = $state(shell.promptPath());
  const title = $derived(`visitor@janos: ${path} — zsh`);

  const promptHtml = () =>
    `<span class="u">visitor</span><span class="dim">@</span><span class="h">janos</span><span class="dim">:</span><span class="p">${esc(shell.promptPath())}</span><span class="dim">$</span>&nbsp;`;

  /** Print whatever a command left without a trailing newline, then drop open styles. */
  function flushStreams() {
    for (const key of ["out", "err"] as const) {
      const s = streams[key];
      if (s.partial) appendLines([s.ansi.render(s.partial)], key === "err");
      s.partial = "";
      s.ansi.reset();
    }
  }

  // History navigation: `hi` walks shell.history; past the end is the draft.
  let hi = 0;
  let draft = "";
  // The foreground command, if any. It owns the terminal until it settles
  // or Ctrl+C aborts it; the prompt is hidden meanwhile and Enter waits.
  let running = $state.raw<AbortController | null>(null);
  /** Inline completion shown after the caret; Tab or → accepts it. */
  let ghost = $state("");

  function syncWidth() {
    kbd.style.width = Math.max(2, kbd.value.length + 1) + "ch";
  }
  function setInput(v: string) {
    kbd.value = v;
    syncWidth();
  }
  function caretEnd() {
    try {
      kbd.setSelectionRange(kbd.value.length, kbd.value.length);
    } catch {}
  }
  function updateGhost() {
    const completion = running ? null : shell.complete(kbd.value);
    const capped = kbd.scrollWidth > kbd.clientWidth + 1;
    ghost =
      !capped && completion?.candidate
        ? completion.candidate.slice(completion.token.length)
        : "";
  }
  function acceptSuggestion() {
    if (!ghost) return false;
    const completion = shell.complete(kbd.value);
    if (!completion?.candidate) return false;
    setInput(completion.prefix + completion.candidate);
    caretEnd();
    updateGhost();
    return true;
  }
  function resetInput() {
    draft = "";
    hi = shell.history.length;
    setInput("");
    ghost = "";
  }

  async function submit(raw: string) {
    if (running) return;
    const session = shell;
    appendLines([promptHtml() + esc(raw)]);
    const controller = new AbortController();
    running = controller;
    resetInput();
    scrollDown();
    await session.run(raw, { signal: controller.signal });
    // `exit` or the close button ended this session while the command ran
    if (session !== shell || running !== controller) return;
    flushStreams();
    running = null;
    path = shell.promptPath();
    // Anything typed while the command ran stays in the input (type-ahead).
    hi = shell.history.length;
    updateGhost();
    scrollDown();
  }

  /** Ctrl+C: abort the foreground command, or abandon the line being typed. */
  function interrupt() {
    if (running) {
      running.abort();
      appendLines(["^C"]);
    } else {
      appendLines([promptHtml() + esc(kbd.value) + "^C"]);
      resetInput();
    }
    scrollDown();
  }

  /** A fresh shell in a clean window; whatever the old one was running is abandoned. */
  function startSession() {
    running?.abort();
    running = null;
    shell = newShell();
    lines = [];
    for (const s of Object.values(streams)) {
      s.partial = "";
      s.ansi.reset();
    }
    resetInput();
    path = shell.promptPath();
  }

  function onInput() {
    syncWidth();
    updateGhost();
  }
  function onSubmit(e: SubmitEvent) {
    // Mobile keyboards submit the form ("go") — same as Enter.
    e.preventDefault();
    void submit(kbd.value);
  }
  function onKeydown(e: KeyboardEvent) {
    const ctrlOnly = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    // Autofill and some IMEs dispatch keydown without a key.
    const key = (e.key ?? "").toLowerCase();
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.isComposing) return;
      void submit(kbd.value);
    } else if (ctrlOnly && key === "c") {
      // With a selection Ctrl+C is the platform's copy (Windows, Linux).
      if (kbd.selectionStart !== kbd.selectionEnd || String(window.getSelection())) return;
      e.preventDefault();
      interrupt();
    } else if (ctrlOnly && key === "l") {
      e.preventDefault();
      host.clear();
    } else if (ctrlOnly && key === "u") {
      e.preventDefault();
      kbd.setRangeText("", 0, kbd.selectionStart ?? kbd.value.length, "start");
      syncWidth();
      updateGhost();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (shell.history.length) {
        if (hi === shell.history.length) draft = kbd.value;
        hi = Math.max(0, hi - 1);
        setInput(shell.history[hi] ?? "");
        caretEnd();
        updateGhost();
      }
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (shell.history.length) {
        hi = Math.min(shell.history.length, hi + 1);
        setInput(hi === shell.history.length ? draft : shell.history[hi]!);
        caretEnd();
        updateGhost();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      ghost = "";
    } else if (
      e.key === "ArrowRight" &&
      !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey &&
      !e.isComposing &&
      kbd.selectionStart === kbd.value.length &&
      kbd.selectionEnd === kbd.value.length
    ) {
      if (acceptSuggestion()) e.preventDefault();
    } else if (e.key === "Tab") {
      // Shift+Tab, modifiers, IME, and input with nothing to complete all
      // escape to native focus order — Tab is only ours when it completes or lists.
      const completion = running ? null : shell.complete(kbd.value);
      if (!shouldInterceptTab(e, completion)) return;
      e.preventDefault();
      if (acceptSuggestion()) return;
      const { prefix, matches } = completion!;
      if (matches.length === 1) {
        setInput(prefix + matches[0]);
        caretEnd();
        updateGhost();
      } else {
        // list the choices by their last path segment, like a shell does
        appendLines([
          promptHtml() + esc(kbd.value),
          esc(matches.map((m) => m.replace(/^.*\/(?=.)/, "")).join("   ")),
        ]);
        scrollDown();
      }
    }
  }

  const focusKbd = () => kbd.focus({ preventScroll: true });
  function onScreenClick(e: MouseEvent) {
    // the prompt is the only interactive thing in the screen; clicks on it
    // (or anywhere else that owns focus) are left alone — and focusing here
    // is user-initiated, so it never summons a mobile keyboard on its own
    if ((e.target as HTMLElement).closest("a,button,input")) return;
    if (!String(window.getSelection())) focusKbd();
  }

  // ---- window ---------------------------------------------------------------
  // The terminal is a window: the title bar drags it, the edges resize it,
  // and the three buttons close, minimise and zoom it. Until it is first
  // moved, resized or zoomed it sits where the page layout centres it.

  type Away = "minimized" | "closed";
  /** What the visitor asked for; `shown` follows once the animation is over. */
  let windowState: "open" | Away = "open";
  let shown = $state(true);
  /** Viewport rectangle of a moved/resized/zoomed window; null while the layout places it. */
  let rect = $state.raw<Rect | null>(null);
  let zoomed = $state(false);
  /** Geometry to return to when zoom is switched off. */
  let unzoomed: Rect | null = null;
  /** Set for good by the first floating placement; see `place`. */
  let landed = $state(false);
  let dockLabel = $state("");

  // Phones get no dragging or edge resizing: the window already fills the width.
  const roomy = () => window.matchMedia("(min-width: 561px)").matches;

  const viewport = () => ({
    w: document.documentElement.clientWidth,
    h: document.documentElement.clientHeight,
  });
  function currentRect(): Rect {
    const r = term.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }

  /** Float the window at `next`, or hand placement back to the page layout. */
  function place(next: Rect | null) {
    rect = next;
    // The floating window is fixed to the viewport, which only holds once
    // its wrapper no longer carries the arrival animation's transform.
    if (next) landed = true;
  }

  // The scene cuts the yarn around the window, so it re-measures whenever the
  // window has moved, resized, left or come back.
  $effect(() => {
    void rect;
    void shown;
    window.dispatchEvent(new Event("termgeometry"));
  });

  /** Follow one pointer from press to release, reporting its travel. */
  function trackPointer(
    handle: HTMLElement,
    down: PointerEvent,
    onMove: (dx: number, dy: number) => void
  ) {
    down.preventDefault(); // no text selection while dragging
    handle.setPointerCapture(down.pointerId);
    const move = (e: PointerEvent) =>
      onMove(e.clientX - down.clientX, e.clientY - down.clientY);
    const stop = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  function onBarPointerDown(e: PointerEvent) {
    if (e.button !== 0 || zoomed || !roomy()) return;
    if ((e.target as HTMLElement).closest("button")) return;
    const start = rect ?? currentRect();
    trackPointer(bar, e, (dx, dy) => {
      place(
        clampRect(
          { ...start, x: start.x + dx, y: start.y + dy },
          viewport(),
          bar.offsetHeight
        )
      );
    });
  }
  function onBarDoubleClick(e: MouseEvent) {
    if (!(e.target as HTMLElement).closest("button")) setZoom(!zoomed);
  }
  function onGripPointerDown(e: PointerEvent, edge: ResizeEdge) {
    if (e.button !== 0 || zoomed || !roomy()) return;
    const start = rect ?? currentRect();
    trackPointer(e.currentTarget as HTMLElement, e, (dx, dy) => {
      place(resizeRect(start, edge, dx, dy, viewport()));
      scrollDown();
    });
  }

  function setZoom(on: boolean) {
    if (on === zoomed) return;
    zoomed = on;
    if (on) {
      unzoomed = rect;
      place({ x: 0, y: 0, ...viewport() });
    } else {
      place(unzoomed);
      unzoomed = null;
    }
    scrollDown();
  }

  function onWindowResize() {
    if (!rect) return;
    place(
      zoomed
        ? { x: 0, y: 0, ...viewport() }
        : clampRect(rect, viewport(), bar.offsetHeight)
    );
  }

  // Open, close and minimise fade with a slight scale; keyboard-driven
  // changes are instant, and reduced motion keeps the fade but not the move.
  let motion: Animation | null = null;
  function animateWindow(away: string, direction: "in" | "out", instant: boolean) {
    motion?.cancel();
    motion = null;
    if (instant) return Promise.resolve();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const hiddenFrame = { opacity: 0, transform: reduced ? "none" : away };
    const shownFrame = { opacity: 1, transform: "none" };
    const easing =
      getComputedStyle(document.documentElement).getPropertyValue("--ease").trim() ||
      "ease-out";
    const animation = term.animate(
      direction === "out" ? [shownFrame, hiddenFrame] : [hiddenFrame, shownFrame],
      { duration: 180, easing, fill: "forwards" }
    );
    motion = animation;
    // a cancelled animation was superseded; whoever cancelled it owns the state
    return animation.finished.then(
      () => {},
      () => {}
    );
  }
  const AWAY: Record<Away, string> = {
    closed: "scale(0.96)",
    minimized: "translateY(24px) scale(0.9)",
  };

  async function hideWindow(next: Away, instant: boolean) {
    if (windowState !== "open") return;
    windowState = next;
    const hadFocus = term.contains(document.activeElement);
    if (next === "closed") {
      running?.abort();
      running = null;
    }
    dockLabel = next === "closed" ? "open terminal" : title;
    await animateWindow(AWAY[next], "out", instant);
    if (windowState !== next) return; // reopened before the animation ended
    shown = false;
    // from here the window is hidden and the launcher can take focus
    await tick();
    motion?.cancel();
    motion = null;
    if (hadFocus) dock.focus({ preventScroll: true });
  }

  async function showWindow(instant: boolean) {
    if (windowState === "open") return;
    const from = windowState;
    windowState = "open";
    if (from === "closed") {
      // a closed window is gone: the next one starts over, back in the middle
      startSession();
      zoomed = false;
      unzoomed = null;
      place(null);
    }
    shown = true;
    await tick();
    view.scrollTop = view.scrollHeight;
    focusKbd();
    await animateWindow(AWAY[from], "in", instant);
    if (windowState !== "open") return;
    motion?.cancel();
    motion = null;
  }

  onMount(() => {
    theme = storedTheme() ?? theme;
    syncWidth();
    ready = true;
  });
</script>

<svelte:window onresize={onWindowResize} />

<section class="termwrap reveal" class:is-landed={landed} data-d="2">
  <h1 class="visually-hidden">{SITE.name} — {SITE.role}: {SITE.tagline}</h1>
  <div
    class="term"
    class:is-floating={rect !== null}
    class:is-zoomed={zoomed}
    id="term"
    bind:this={term}
    hidden={!shown}
    data-theme={theme}
    data-ready={ready ? "true" : undefined}
    data-busy={running ? "true" : undefined}
    style:width={rect ? `${rect.w}px` : null}
    style:height={rect ? `${rect.h}px` : null}
    style:translate={rect ? `${rect.x}px ${rect.y}px` : null}
  >
    <!-- Dragging and double-click zoom are pointer conveniences; the zoom
         button offers the same to keyboards and assistive technology. -->
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="term__bar" bind:this={bar} onpointerdown={onBarPointerDown} ondblclick={onBarDoubleClick}>
      <span class="dots" role={ready ? "group" : undefined} aria-label={ready ? "Window controls" : undefined}>
        {#if ready}
          <!-- A click with detail 0 came from the keyboard or assistive technology. -->
          <button type="button" class="dot dot--close" aria-label="Close terminal" onclick={(e) => hideWindow("closed", e.detail === 0)}></button>
          <button type="button" class="dot dot--min" aria-label="Minimize terminal" onclick={(e) => hideWindow("minimized", e.detail === 0)}></button>
          <button type="button" class="dot dot--zoom" aria-label="Zoom terminal" aria-pressed={zoomed} onclick={() => setZoom(!zoomed)}></button>
        {:else}
          <i></i><i></i><i></i>
        {/if}
      </span>
      <span class="term__title" id="termtitle">{title}</span>
    </div>
    <!-- Clicking the screen is a shortcut to the prompt, which is a labelled,
         focusable input of its own. -->
    <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
    <div class="term__screen" id="screen" bind:this={view} onclick={onScreenClick}>
      <noscript>
        <div class="term__intro">
          <p class="term__name">{SITE.name}</p>
          <p class="term__tag"><span class="k">{SITE.role}</span> — {SITE.tagline}</p>
          <nav class="term__links" aria-label="Shortcuts">
            <a href="#about">about</a>
            <a href="#projects">projects</a>
            <a href={SITE.reposUrl} target="_blank" rel="noopener noreferrer">repos</a>
            <a href={SITE.githubUrl} target="_blank" rel="noopener noreferrer">github</a>
          </nav>
          <details class="term__details" id="about">
            <summary>about</summary>
            {#each ABOUT as paragraph}<p>{paragraph}</p>{/each}
          </details>
          <details class="term__details" id="projects">
            <summary>projects</summary>
            <ul>
              {#each PROJECTS as project (project.slug)}
                <li>
                  <a href={projectUrl(project.slug)} target="_blank" rel="noopener noreferrer">{project.name}</a>
                  <span> — {project.description}</span>
                </li>
              {/each}
            </ul>
            <p>All public repos: <a href={SITE.reposUrl} target="_blank" rel="noopener noreferrer">{reposDisplay}</a></p>
          </details>
        </div>
      </noscript>
      <div id="out" bind:this={out} role="log" aria-live="polite" aria-relevant="additions">{#each lines as line (line.id)}<div class="ln" class:err={line.err}>{@html line.html}</div>{/each}</div>
      <form class="term__line" id="inputline" autocomplete="off" novalidate onsubmit={onSubmit}>
        <label class="prompt" for="cmd"><span class="u">visitor</span><span class="dim">@</span><span class="h">janos</span><span class="dim">:</span><span class="p" id="cwd">{path}</span><span class="dim">$</span></label>
        <span class="cmdwrap"><input id="cmd" bind:this={kbd} name="cmd" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" placeholder=" " aria-label="Terminal command" aria-describedby="terminal-hint" oninput={onInput} onkeydown={onKeydown} /><span class="ghost" id="ghost" aria-hidden="true">{ghost}</span><span class="cursor" aria-hidden="true"></span></span>
      </form>
      <!-- Width of one monospace cell, for commands that lay out columns. -->
      <span bind:this={cell} aria-hidden="true" style="position:absolute;visibility:hidden;white-space:pre">{"0".repeat(20)}</span>
    </div>
    <div class="term__foot"><p class="hint" id="terminal-hint">psst — it's a real shell. type <span class="a">help</span> and hit <kbd>↵</kbd></p></div>
    {#if ready}
      {#each EDGES as edge (edge)}
        <div class="term__grip" data-edge={edge} aria-hidden="true" onpointerdown={(e) => onGripPointerDown(e, edge)}></div>
      {/each}
    {/if}
  </div>
  <!-- Launcher: stands in for the window while it is closed or minimised. -->
  <button type="button" class="dock" bind:this={dock} hidden={shown} onclick={(e) => showWindow(e.detail === 0)}>
    <span class="dock__icon" aria-hidden="true">&gt;_</span><span class="dock__label">{dockLabel}</span>
  </button>
</section>
