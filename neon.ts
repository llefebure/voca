import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  // Declare your Neon services here
  // Managed Better Auth + the PostgREST-compatible Data API: the migration
  // path for this repo's Supabase auth/database clients (see neon-auth and
  // /docs/auth/migrate/from-supabase — `@neon/neon-js/supabase` keeps the
  // `signInWithPassword`/`from()` call shapes). dataApi requires Neon Auth.
  auth: true,
  dataApi: true,
  // Object storage: the private bucket holding the three gated phonon
  // 40m-multilingual checkpoint files the browser-TTS asset route streams
  // (see scripts/tts_assets.py seeder + voca.services.tts_assets). Private
  // access ({} = the default policy) — applied on every branch, same as
  // auth/dataApi.
  buckets: {
    "voca-tts-assets": {},
  },
  // Branch policy: per-branch tuning
  branch: (branch) => {
    if (branch.isDefault) {
      // Default branch: no overrides, uses project defaults
      return {};
    }
    if (!branch.exists) {
      // New non-default branches: auto-expire
      // Run `neon checkout <name>` to create a new branch with these settings
      return { ttl: "7d" };
    }
    // Existing branch: no changes
    return {};
  },
});
