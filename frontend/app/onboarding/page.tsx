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

/**
 * The first-run language pick — the onboarding flow's only step as a form.
 * Continue writes the profile pointer (POST /onboarding/start) and lands the
 * learner directly on their guided conversation (the onboarding agent greets
 * them from its server-written opener).
 */
export default function OnboardingPage() {
  const [selected, setSelected] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const router = useRouter()

  useEffect(() => {
    // Already picked? The app owns everything after the pick: '/' gates into
    // the pending onboarding conversation (or the normal chat when complete).
    const checkProfile = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
          router.push('/auth')
          return
        }
        const { data: profile } = await supabase
          .from('profiles')
          .select('target_language')
          .eq('id', user.id)
          .maybeSingle()
        if (profile?.target_language) router.replace('/')
      } catch (error) {
        console.error('Error checking the signed-in user:', error)
      }
    }
    checkProfile()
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
      const data = (await response.json()) as { session_id: string }
      // The conversation opens via the chat page's continue path (it replays
      // the opener) and cleans its own URL afterwards.
      router.replace(`/?session=${data.session_id}`)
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
          <p className="text-primary-foreground/80 mt-1">Pick your language of interest</p>
        </div>

        <CardContent className="p-8">
          <div className="space-y-6">
            <div className="space-y-3">
              <Label>What do you want to learn?</Label>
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
            <p className="text-center text-sm text-muted-foreground">
              Next: a short chat so your tutor gets to know you — your goals, your interests,
              nothing to type into forms.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
