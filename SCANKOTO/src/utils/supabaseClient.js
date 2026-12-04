import { createClient } from '@supabase/supabase-js';

const sanitizeEnv = (value) =>
  (value || '').trim().replace(/^["']|["']$/g, '').trim();

const rawUrl = sanitizeEnv(import.meta.env.VITE_SUPABASE_URL);
const rawKey = sanitizeEnv(import.meta.env.VITE_SUPABASE_ANON_KEY);

export const missingEnvVars = [
  !rawUrl && 'VITE_SUPABASE_URL',
  !rawKey && 'VITE_SUPABASE_ANON_KEY'
].filter(Boolean);

export const isSupabaseConfigured = missingEnvVars.length === 0;

if (!isSupabaseConfigured) {
  console.error(
    `[SCANKOTO] Missing environment variable(s): ${missingEnvVars.join(', ')}`
  );
}

export const supabase = createClient(
  rawUrl || 'https://placeholder.supabase.co',
  rawKey || 'placeholder-anon-key'
);