// Tailwind v4's PostCSS compiler for the webpack production build
// (`next build --webpack`). Turbopack dev uses the `@tailwindcss/turbopack`
// loader in next.config.ts; this config is what makes the production CSS
// include the generated utility classes.
const config = {
  plugins: {
    "@tailwindcss/postcss": {},
  },
}

export default config
