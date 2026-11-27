<script lang="ts">
  import "../styles/global.css";
  import { page } from "$app/state";
  import { SITE } from "../lib/profile";
  import type { LayoutProps } from "./$types";

  let { children }: LayoutProps = $props();

  const canonical = $derived(new URL(page.url.pathname, SITE.url).href);
  const ogImage = new URL("/og.png", SITE.url).href;
  const ogImageAlt = `${SITE.title} — social preview`;
</script>

<svelte:head>
  <title>{SITE.title}</title>
  <meta name="description" content={SITE.description} />
  <link rel="canonical" href={canonical} />

  <meta property="og:type" content="website" />
  <meta property="og:title" content={SITE.title} />
  <meta property="og:description" content={SITE.description} />
  <meta property="og:image" content={ogImage} />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content={ogImageAlt} />
  <meta property="og:url" content={canonical} />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content={SITE.title} />
  <meta name="twitter:description" content={SITE.description} />
  <meta name="twitter:image" content={ogImage} />
  <meta name="twitter:image:alt" content={ogImageAlt} />
</svelte:head>

{@render children()}
