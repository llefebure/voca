'use client'

import { useState, useEffect } from 'react'
import { neon } from '@/lib/neon'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Card, CardContent } from '@/components/ui/card'
import { useRouter } from 'next/navigation'
import { LanguagesIcon, ChevronRight, CheckCircle } from 'lucide-react'
import { toast } from '@/components/ui/toast'
import { BACKEND_URL } from '@/lib/api'
import { SUPPORTED_LANGUAGES, UPCOMING_LANGUAGES } from '@/lib/languages'
import { useLanguage } from '@/components/language-context'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { OnboardingChat } from '@/components/onboarding/onboarding-chat'

/**
 * Per-language onboarding: a language pick, then the guided conversation in
 * its own modal on this page — visually distinct from the regular chats. The
 * page serves the first run ("Welcome to Voca": no language onboarded yet)
 * and the add-flow opened from the sidebar's "Add new language…" equally; a
 * completed user who ends up here legitimately picks their next language.
 *
 * The modal only ever leaves for the app via the conversation's own
 * conclusion ("Start chatting"): completing stamps the per-language onboarding
 * (user_languages.onboarded_at), moves the pointer to the new language, and
 * the context refresh makes it appear in the sidebar picker. A pending
 * learner who dismisses the modal lands on '/' and is gated straight back
 * here, where the mount check rejoins the open conversation.
 */
export default function OnboardingPage() {
  const [selected, setSelected] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  // 'pick': the language picker; 'chat': the guided conversation modal.
  const [phase, setPhase] = useState<'pick' | 'chat'>('pick')
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [language, setLanguage] = useState<string | null>(null)
  const router = useRouter()
  const { onboardedLanguages, refresh } = useLanguage()

  const onboarded = new Set(onboardedLanguages.map((row) => row.language))
  const available = SUPPORTED_LANGUAGES.filter((lang) => !onboarded.has(lang.code))
  const isFirstRun = onboardedLanguages.length === 0

  useEffect(() => {
    const checkProfile = async () => {
      try {
        const { data: authData } = await neon.auth.getSession()
        const user = authData?.user ?? null
        if (!user) {
          router.push('/auth')
          return
        }
        // Rejoin first: a bodyless POST /onboarding/start resumes any open
        // guided conversation (a reloaded first-run, or an in-flight pick
        // from the add-flow) and never creates one. 404 = nothing open →
        // the picker (also where completed users land to add a language).
        const session = authData?.session ?? null
        const response = await fetch(`${BACKEND_URL}/onboarding/start`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${session?.token}`,
            'Content-Type': 'application/json',
          },
        })
        if (response.ok) {
          const data = (await response.json()) as { session_id: string; language?: string }
          setSessionId(data.session_id)
          setLanguage(data.language ?? null)
          setPhase('chat')
          return
        }
        setPhase('pick')
      } catch (error) {
        console.error('Error checking the signed-in user:', error)
        // A failed check must not lock the learner out: the picker restarts
        // cleanly (an open conversation rejoins through start-with-language).
        setPhase('pick')
      }
    }
    checkProfile()
  }, [router])

  const start = async () => {
    if (!selected || submitting) return
    setSubmitting(true)
    try {
      const { data: authData } = await neon.auth.getSession()
      const session = authData?.session ?? null
      const response = await fetch(`${BACKEND_URL}/onboarding/start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${session?.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ language: selected }),
      })
      if (!response.ok) {
        if (response.status === 409) {
          // That language onboarded meanwhile (raced from elsewhere) — the
          // list of offers is stale; refresh the context and stay here.
          toast({
            title: 'Already onboarded',
            description: 'That language is in your list — pick a different one.',
            type: 'error',
          })
          void refresh()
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

  const finishAndLeave = () => {
    // The completed language just appeared server-side; refresh the context
    // so the sidebar picker lists it as soon as we land on the chat.
    void refresh()
    router.replace('/')
  }

  const heading = isFirstRun ? 'Welcome to Voca' : 'Add a language'
  const question = isFirstRun ? 'What do you want to learn first?' : 'What next?'

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      {/* overflow-hidden clips the square primary header to the card's own
          rounded corners (top included). */}
      <Card className="w-full max-w-xl overflow-hidden shadow-xl border-none bg-card">
        <div className="bg-primary p-8 text-primary-foreground text-center">
          <div className="mx-auto w-14 h-14 rounded-full bg-primary-foreground/15 flex items-center justify-center mb-3">
            <LanguagesIcon className="h-7 w-7" />
          </div>
          <h1 className="text-3xl font-bold">{heading}</h1>
        </div>

        <CardContent className="p-8">
          <div className="space-y-6">
            {available.length > 0 ? (
              <div className="space-y-3">
                <Label>{question}</Label>
                <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="Target language">
                  {available.map((lang) => (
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
                <Button
                  className="w-full h-12 rounded-xl text-lg"
                  disabled={!selected || submitting}
                  onClick={() => void start()}
                >
                  {submitting ? 'Setting up…' : 'Continue'} <ChevronRight className="ml-2 h-5 w-5" />
                </Button>
              </div>
            ) : (
              <p className="text-center text-muted-foreground">
                {
                  'You have onboarded every supported language — new ones are coming soon.'
                }
              </p>
            )}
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
                onDone={finishAndLeave}
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
