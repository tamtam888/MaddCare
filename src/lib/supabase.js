import { createClient } from '@supabase/supabase-js'
import { isInvitePath, isInviteProofPath, isRoleSignoutPath } from './pilotInviteAcceptance'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey)

export const supabase = createClient(
  supabaseUrl || 'https://placeholder.supabase.co',
  supabaseAnonKey || 'placeholder-anon-key',
  typeof window !== 'undefined' && (isInvitePath(window.location.pathname) || isInviteProofPath(window.location.pathname) || isRoleSignoutPath(window.location.pathname))
    ? { auth: { detectSessionInUrl: false, persistSession: false, autoRefreshToken: false, storageKey: "mc-inactive-main-client-v1" } } : undefined,
)
