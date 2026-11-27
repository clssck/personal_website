## Development

The site is a SvelteKit app prerendered to static files. Use Bun for every script:

```
bun run dev      # Vite dev server on http://localhost:5173, runs in the foreground
bun run check    # svelte-check: components and TypeScript
bun run build    # static site -> dist/
bun test         # unit tests plus the real-Chrome suite (needs CHROME_PATH or a known Chrome install)
```

Start the dev server as a background job and stop that job when you are done.

## Documentation

Full documentation: https://svelte.dev/docs (index for agents: https://svelte.dev/llms.txt)

Consult these guides before working on related tasks:

- [Adding pages, layouts or endpoints](https://svelte.dev/docs/kit/routing)
- [Working with Svelte components and runes](https://svelte.dev/docs/svelte/what-are-runes)
- [Prerendering and other page options](https://svelte.dev/docs/kit/page-options)
- [Static output with adapter-static](https://svelte.dev/docs/kit/adapter-static)
- [Adding styles](https://svelte.dev/docs/svelte/scoped-styles)
