'use client'

import { useState, useEffect } from 'react'
import { neon } from '@/lib/neon'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useRouter } from 'next/navigation'
import { Settings } from 'lucide-react'
import { DashboardLayout } from '@/components/dashboard-layout'
import { useLanguage } from '@/components/language-context'
import { languageName } from '@/lib/languages'

export default function ProfilePage() {
  const [loading, setLoading] = useState(true)
  const router = useRouter()
  // The active language pointer lives in profiles.target_language; switching
  // languages happens in the sidebar dropdown.
  const { activeLanguage } = useLanguage()

  useEffect(() => {
    const checkUser = async () => {
      try {
        const { data } = await neon.auth.getSession()
        const user = data?.user ?? null
        if (!user) router.push('/auth')
      } catch (error) {
        console.error('Error checking the signed-in user:', error)
      } finally {
        setLoading(false)
      }
    }
    checkUser()
  }, [router])

  if (loading) return (
    <DashboardLayout title="Profile">
      <div className="flex h-full items-center justify-center text-muted-foreground">Loading profile...</div>
    </DashboardLayout>
  )

  return (
    <DashboardLayout title="My Profile">
      <div className="mx-auto max-w-4xl space-y-8 p-4 md:p-8">
        <div className="grid gap-6 md:grid-cols-3">
          <Card className="md:col-span-1 border-t-4 border-t-primary">
            <CardHeader>
              <CardTitle className="text-lg flex items-center gap-2">
                <Settings className="h-5 w-5 text-muted-foreground" />
                Account
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-2">
                <Label className="text-xs text-muted-foreground uppercase tracking-wider">Target language</Label>
                <p className="text-2xl font-bold">{languageName(activeLanguage)}</p>
                <p className="text-xs text-muted-foreground">Switch languages from the sidebar.</p>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    </DashboardLayout>
  )
}
