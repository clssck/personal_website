import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    sveltekit({
      compilerOptions: {
        // Runes mode for the project's own components; libraries decide for themselves.
        runes: ({ filename }) =>
          filename.split(/[/\\]/).includes("node_modules") ? undefined : true,
      },
      // Every route is prerendered to plain files in dist/, which the
      // Dockerfile and the browser tests serve as-is.
      adapter: adapter({ pages: "dist", assets: "dist" }),
    }),
  ],
});
