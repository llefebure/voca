import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  async headers() {
    // Cross-origin isolation for the browser speech engine: the threaded wasm
    // builds only spawn their worker threads when the page is isolated. The
    // model files are same-origin (the cookie-gated /api/tts-assets proxy) and
    // the voice files are public, CORS-verified huggingface.co fetches — both
    // pass require-corp as cors-mode fetches without credentials. If a future
    // cross-origin embed ever stalls here, the alternative is a COEP
    // `credentialless` carve-out.
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
    ]
  },
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
