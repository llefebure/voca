'use client'

import { useState, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { useRouter } from 'next/navigation'
import { LanguagesIcon, ChevronRight, CheckCircle } from 'lucide-react'
import { toast } from '@/components/ui/toast'
import { BACKEND_URL } from '@/lib/api'
import {
  SUPPORTED_LANGUAGES,
  UPCOMING_LANGUAGES,
} from '@/lib/languages'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { OnboardingChat } from '@/components/onboarding/onboarding-chat'

/**
 * The first-run onboarding: a language pick, then the guided conversation in
 * its own modal on this page — visually distinct from the regular chats. The
 * modal only ever leaves for the app via the conversation's own conclusion
 * ("Start chatting"); a pending learner who dismisses it lands on '/' and is
 * gated straight back here, where the mount check rejoins the open
 * conversation.
 */
export default function OnboardingPage() {
  const [selected, setSelected] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  // 'pick': the language picker; 'chat': the guided conversation modal.
  const [phase, setPhase] = useState<'pick' | 'chat'>('pick')
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [language, setLanguage] = useState<string | null>(null)
  const router = useRouter()

  const rejoin = async (accessToken: string | undefined) => {
    // Already picked? Rejoin the open guided conversation (idempotent POST,
    // deliberately with no body) instead of re-showing the picker.
    const response = await fetch(`${BACKEND_URL}/onboarding/start`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
    })
    if (!response.ok) {
      // 409 = concluded meanwhile (or transient failure) — the app can
      // decide on the next '/' visit; don't loop on a failed read.
      router.replace('/')
      return
    }
    const data = (await response.json()) as { session_id: string; language?: string }
    setSessionId(data.session_id)
    setLanguage(data.language ?? null)
    setPhase('chat')
  }

  useEffect(() => {
    const checkProfile = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
          router.push('/auth')
          return
        }
        const { data: profile } = await supabase
          .from('profiles')
          .select('target_language, onboarded_at')
          .eq('id', user.id)
          .maybeSingle()
        if (profile?.onboarded_at) router.replace('/')
        else if (profile?.target_language) {
          const {
            data: { session },
          } = await supabase.auth.getSession()
          setLanguage(profile.target_language)
          await rejoin(session?.access_token)
        }
      } catch (error) {
        console.error('Error checking the signed-in user:', error)
      }
    }
    checkProfile()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router])

  const start = async () => {
    if (!selected || submitting) return
    setSubmitting(true)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      const response = await fetch(`${BACKEND_URL}/onboarding/start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session?.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ language: selected }),
      })
      if (!response.ok) {
        if (response.status === 409) {
          // Onboarding concluded while the picker was open — nothing to pick.
          router.replace('/')
          return
        }
        const detail = (await response.json().catch(() => null)) as { detail?: string } | null
        toast({
          title: 'Error',
          description: detail?.detail ?? 'Could not start onboarding.',
          type: 'error',
        })
        return
      }
      const data = (await response.json()) as { session_id: string; language?: string }
      // The guided conversation opens right here, in its own modal.
      setSessionId(data.session_id)
      setLanguage(data.language ?? selected)
      setPhase('chat')
    } catch {
      toast({
        title: 'Error',
        description: 'Could not start onboarding.',
        type: 'error',
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <Card className="w-full max-w-xl shadow-xl border-none bg-card">
        <div className="bg-primary p-8 text-primary-foreground text-center">
          <div className="mx-auto w-14 h-14 rounded-full bg-primary-foreground/15 flex items-center justify-center mb-3">
            <LanguagesIcon className="h-7 w-7" />
          </div>
          <h1 className="text-3xl font-bold">Welcome to Voca</h1>
        </div>

        <CardContent className="p-8">
          <div className="space-y-6">
            <div className="space-y-3">
              <Label>What do you want to learn first?</Label>
              <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Target language">
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <Button
                    key={lang.code}
                    variant={selected === lang.code ? 'default' : 'outline'}
                    className="h-12 text-lg"
                    onClick={() => setSelected(lang.code)}
                  >
                    {selected === lang.code && <CheckCircle className="mr-2 h-5 w-5" />}
                    {lang.name}
                  </Button>
                ))}
                {UPCOMING_LANGUAGES.map((name) => (
                  <Button key={name} variant="outline" disabled className="h-12 text-lg">
                    {name}
                    <span className="ml-2 text-xs text-muted-foreground">Coming soon</span>
                  </Button>
                ))}
              </div>
            </div>
            <Button
              className="w-full h-12 rounded-xl text-lg"
              disabled={!selected || submitting}
              onClick={() => void start()}
            >
              {submitting ? 'Setting up…' : 'Continue'} <ChevronRight className="ml-2 h-5 w-5" />
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* The guided conversation lives in its own modal (never the regular
          chat page): dismissing it routes '/' only to be gated straight back
          here, so the pick stays front and center until concluded. */}
      {sessionId && (
        <Dialog
          open={phase === 'chat'}
          onOpenChange={(open) => {
            if (!open) router.replace('/')
          }}
        >
          <DialogContent
            showCloseButton={false}
            className="flex h-[85dvh] max-w-2xl flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl"
          >
            <DialogHeader className="border-b px-6 py-4 text-left">
              <DialogTitle>A quick chat to get to know you</DialogTitle>
            </DialogHeader>
            <div className="flex min-h-0 flex-1 flex-col">
              <OnboardingChat
                sessionId={sessionId}
                language={language ?? 'es'}
                onDone={() => router.replace('/')}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
